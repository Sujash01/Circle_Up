#!/usr/bin/env python3
"""Permanent disposable local PostgreSQL concurrency harness for Razorpay lifecycle.

Runs independent TCP psql sessions with explicit lock-wait barriers, bounded timeouts,
deadlock tracking, and post-race persisted-state verification. Never target hosted or
production databases.
"""
import argparse
from collections import Counter
import queue
import re
import threading
import json
import os
import shutil
import subprocess
import sys
import time
import uuid


def find_psql(explicit: str | None) -> str:
    if explicit:
        return explicit
    found = shutil.which("psql")
    if found:
        return found
    for ver in ("18", "17", "16", "15"):
        candidate = rf"C:\Program Files\PostgreSQL\{ver}\bin\psql.exe"
        if os.path.exists(candidate):
            return candidate
    raise SystemExit("psql not found; pass --psql path")


def fp(hex_byte: str) -> str:
    return f"decode(repeat('{hex_byte}',32),'hex')"


def require(condition, detail):
    if not condition:
        raise RuntimeError(detail)


def expect(state, text, expected):
    code, fragment = expected
    require(state == code and fragment in text, (state, text[:500], expected))


OK = ("00000", "")


class Session:
    """One persistent backend. One SQL statement per marker, including errors."""
    def __init__(self, args):
        self.proc = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.STDOUT, text=True, bufsize=1)
        self.lines = queue.Queue()
        threading.Thread(target=self.read, daemon=True).start()

    def read(self):
        for line in self.proc.stdout:
            self.lines.put(line.rstrip())
        self.lines.put(None)

    def send(self, sql):
        self.marker = uuid.uuid4().hex
        self.proc.stdin.write(sql.rstrip().rstrip(";") + ";\n\\echo " + self.marker + " :SQLSTATE\n")
        self.proc.stdin.flush()

    def receive(self, expected=OK):
        lines = []
        deadline = time.monotonic() + 15
        while True:
            line = self.lines.get(timeout=max(0, deadline - time.monotonic()))
            require(line is not None, ("unexpected EOF", lines))
            if line.startswith(self.marker + " "):
                output = "\n".join(lines)
                expect(line.split()[1], output, expected)
                if expected == OK:
                    require(not any("ERROR:" in item or "FATAL:" in item for item in lines), lines)
                return output
            lines.append(line)

    def query(self, sql, expected=OK):
        self.send(sql)
        return self.receive(expected)

    def close(self):
        try:
            self.proc.stdin.close()
            require(self.proc.wait(timeout=12) == 0, "psql failed")
        finally:
            if self.proc.poll() is None:
                self.proc.kill()
                self.proc.wait()
                raise RuntimeError("psql did not exit")


class Harness:
    def __init__(self, psql, host, port, user, dbname, commit_runs, rollback_runs):
        require(host == "127.0.0.1" and re.fullmatch(r"test[a-z0-9_]+", dbname), "unsafe target")
        require(re.fullmatch(r"[a-z_][a-z0-9_]*", user), "invalid user")
        require(os.path.realpath(os.environ["CIRCLEUP_TEST_DATA"]).upper().startswith("D:/".replace("/", os.sep)),
                "expected disposable data on D:")
        self.commit_runs, self.rollback_runs = commit_runs, rollback_runs
        self.sessions = []
        self.orders = []
        self.races = 0
        try:
            for index in range(4):
                session = Session([psql, "-X", "-w", "-h", host, "-p", str(port), "-U", user,
                                   "-d", dbname, "-Atq", "-v", "VERBOSITY=verbose"])
                self.sessions.append(session)
                identity = session.query("select current_database(),system_identifier,inet_server_addr(),"
                                         "current_setting('data_directory') from pg_control_system()").split("|")
                require(identity[:3] == [dbname, os.environ["CIRCLEUP_TEST_SYSTEM_ID"], host]
                        and os.path.samefile(identity[3], os.environ["CIRCLEUP_TEST_DATA"]), identity)
                session.query("set statement_timeout='10s'")
                session.query("set lock_timeout='5s'")
                session.query("set idle_in_transaction_session_timeout='20s'")
                session.pid = int(session.query("select pg_backend_pid()"))
                if index:
                    session.query("set role service_role")
                    session.query("set request.jwt.claim.role='service_role'")
                    require(session.query("select current_user") == "service_role", "wrong role")
            require(len({s.pid for s in self.sessions}) == 4, "missing independent backend")
            self.fixture, *self.apps = self.sessions
            self.deadlocks = self.fixture.query("select deadlocks from pg_stat_database where datname=current_database()")
            self.setup()
        except BaseException:
            self.close()
            raise

    def close(self):
        failures = []
        for session in self.sessions:
            try:
                session.close()
            except Exception as exc:
                failures.append(str(exc))
        require(not failures, failures)

    def run_sql(self, sql):
        prefix = "SELECT set_config('request.jwt.claim.role','service_role',false);"
        if sql.startswith(prefix):
            return self.apps[0].query(sql[len(prefix):])
        return self.fixture.query(sql)

    def snapshot(self):
        return sorted(self.run_sql(self.snapshot_sql).splitlines())

    def setup(self):
        tables = self.run_sql("select quote_ident(tablename) from pg_tables where schemaname='public' order by 1")
        self.snapshot_sql = " union all ".join(
            f"select '{name}',count(*),md5(string_agg(h,'' order by h)) from "
            f"(select md5(t::text) h from public.{name} t) s" for name in tables.splitlines())
        self.owner = self.run_sql("SELECT id FROM public.admin_users WHERE role='owner' AND is_active ORDER BY id LIMIT 1;")
        self.prod = self.run_sql(
            "INSERT INTO public.products(serial_number,name,slug,price,stock,category) "
            "VALUES ('HARNESS-'||replace(gen_random_uuid()::text,'-',''),'Harness','harness-'||replace(gen_random_uuid()::text,'-',''),1000,100000,'test') "
            "RETURNING id;"
        ).splitlines()[0]

    def make_order(self, tag: str, bind_provider: str | None = None, with_token: bool = False):
        clean_tag = "".join(c if c.isalnum() or c == "-" else "-" for c in tag[:20].upper())
        onum = f"ORD-H-{clean_tag}"
        tok = str(uuid.uuid4())
        tok_sql = f"sha256(convert_to('{tok}','UTF8'))" if with_token else "NULL"
        bind_sql = f"'{bind_provider}'" if bind_provider else "NULL"
        oid = self.run_sql(f"""
            WITH o AS (
              INSERT INTO public.orders(order_number,customer_name,customer_email,total_amount,subtotal,
                status,payment_status,payment_method,razorpay_mode,razorpay_order_id,razorpay_creation_hash,
                is_payment_unresolved,is_reservation_held)
              VALUES ('{onum}','Harness','h@example.invalid',1000,1000,
                'PENDING','PENDING','RAZORPAY','test',{bind_sql},{tok_sql},false,false)
              RETURNING id
            ),
            oi AS (
              INSERT INTO public.order_items(order_id,product_id,name,price,quantity)
              SELECT id,'{self.prod}','Harness',1000,1 FROM o RETURNING id, order_id
            ),
            ir AS (
              INSERT INTO public.inventory_reservations(order_id,order_item_id,product_id,quantity,status)
              SELECT order_id,id,'{self.prod}',1,'HELD' FROM oi RETURNING id, order_id
            ),
            im AS (
              INSERT INTO public.inventory_movements(product_id,order_id,reservation_id,movement_type,quantity_delta,
                stock_before,stock_after,idempotency_key,reason)
              SELECT '{self.prod}',order_id,id,'RESERVE',-1,100000,99999,'reserve:'||id,'Harness' FROM ir
              RETURNING id
            )
            SELECT id FROM o;
        """).splitlines()[0]
        self.orders.append(oid)
        return oid, onum, tok

    def expected(self, index):
        name, flip = self.name, self.flip
        if name == "owner_release_exact_duplicate":
            return "P0001", "DEFINITIVE_NON_PAYMENT_EVIDENCE_REQUIRED"
        if name in ("release_auth_vs_capture", "release_auth_vs_new_evidence") and index == int(flip):
            if flip:
                return "40001", "CANDIDATE_SET_CHANGED_RETRY_REQUIRED"
            if name.endswith("capture"):
                return "P0001", "PROVIDER_CLOSURE_UNVERIFIED"
            return "P0001", "DEFINITIVE_NON_PAYMENT_EVIDENCE_REQUIRED"
        if name == "clear_vs_review_resolution" and ((flip and not index) or (self.rb and index)):
            return "P0001", "Open journal review"
        if not index or self.rb:
            return OK
        if name == "candidate_set_expansion_40001_retry":
            return "40001", "CANDIDATE_SET_CHANGED_RETRY_REQUIRED"
        if name == "bind_cross_order_duplicate":
            return "23505", "duplicate key"
        if name == "hold_vs_release_eligibility" and flip:
            return "P0001", "Payment review target is not eligible"
        if name == "hold_vs_release_eligibility" or (flip and name.startswith("release_vs_")):
            return "P0001", "Cannot release this payment reservation"
        if flip and name in ("bind_vs_order_evidence", "bind_vs_competing_order_claim"):
            return "P0001", "Provider binding conflicts"
        if flip and name == "capture_vs_gateway_uncertainty":
            return "P0001", "Payment review target is not eligible"
        if flip and name in ("resolve_stale_vs_new_evidence", "clear_fulfill_vs_new_conflict",
                             "transitive_conflict_vs_clearance"):
            return "P0001", "REVIEW_REFRESH_REQUIRED"
        if flip and name == "clear_vs_independent_hold":
            return "P0001", "does not satisfy verified"
        if name == "clear_competing_decisions":
            return "P0001", "conflicting decision"
        if name == "resolve_competing_decisions":
            return "P0001", "conflicting resolution"
        return OK

    def wait_for(self, waiter, leader):
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            if self.run_sql(f"select {leader.pid}=any(pg_blocking_pids({waiter.pid}))") == "t":
                return
            time.sleep(.005)
        raise RuntimeError(("missing lock", self.name, waiter.pid, leader.pid))

    def race(self, first, second, rb, third=None):
        ops = [first, second] + ([third] if third else [])
        parties = self.apps[:len(ops)]
        leader = parties[0]
        expansion = self.name == "candidate_set_expansion_40001_retry"
        disconnected = self.name == "mode_isolation_test_vs_live_same_id"
        before = self.snapshot() if rb else None
        for session in parties:
            session.query("begin")
            require(session.query("select current_user") == "service_role", "role drift")
        expected = [self.expected(j) for j in range(len(ops))]
        if expected[0] != OK:
            # A rejected statement drops its row locks. Retain the same target
            # row across savepoint rollback to synchronize the waiting writer.
            leader.query(f"select id from public.orders where id='{self.orders[0]}' for update")
            leader.query("savepoint reject")
        leader.query(first, expected[0])
        if expected[0] != OK:
            leader.query("rollback to reject")
        for session, op in zip(parties[1:], ops[1:]):
            session.send(op)
            if not disconnected:
                self.wait_for(session, leader)
        if disconnected:
            parties[1].receive()
        leader.query("rollback" if rb else "commit")
        for j, session in enumerate(parties[1:], 1):
            if not disconnected:
                session.receive(expected[j])
            if expected[j][0] == "40001":
                session.query("select 1", ("25P02", "transaction is aborted"))
                session.query("rollback")
                session.query("begin")
                if expansion:
                    require(self.run_sql(f"select count(*) from public.razorpay_evidence_observations "
                                         f"where claimed_order_id='{self.orders[0]}'") == "0", "partial write")
                    require(json.loads(session.query(ops[j]))["associationState"] == "CONFLICT", "retry")
                else:
                    reason = ("not eligible for unpaid" if self.name.endswith("capture")
                              else "REVIEW_REFRESH_REQUIRED")
                    session.query(ops[j], ("P0001", reason))
                    self.states["P0001"] += 1
                    session.query("rollback")
                    continue
            session.query("rollback" if rb or expected[j][0] == "P0001" or expected[j][0] == "23505" else "commit")
        if rb:
            after = self.snapshot()
            require(before == after, ("rollback changed public state", self.name, set(before) ^ set(after)))
        self.races += 1
        self.states.update(code for code, _ in expected if code != "00000")
        return {"locked": not disconnected, "restored": rb and before is not None}

    def race3(self, first, second, third, rb):
        return self.race(first, second, rb, third)

    def run_all(self) -> int:
        scenarios = [
            ("order_obs_exact_retry", self.sc_order_obs_exact_retry),
            ("order_obs_conflict_fingerprint", self.sc_order_obs_conflict_fingerprint),
            ("order_obs_cross_order_provider", self.sc_order_obs_cross_order_provider),
            ("bind_same_order_duplicate", self.sc_bind_same_order_duplicate),
            ("bind_cross_order_duplicate", self.sc_bind_cross_order_duplicate),
            ("bind_vs_order_evidence", self.sc_bind_vs_order_evidence),
            ("payment_obs_shared_identity", self.sc_payment_obs_shared_identity),
            ("payment_obs_multiple_captures", self.sc_payment_obs_multiple_captures),
            ("resolve_stale_vs_new_evidence", self.sc_resolve_stale_vs_new_evidence),
            ("resolve_vs_conflict_retry", self.sc_resolve_vs_conflict_retry),
            ("resolve_exact_duplicate", self.sc_resolve_exact_duplicate),
            ("resolve_competing_decisions", self.sc_resolve_competing_decisions),
            ("capture_exact_duplicate", self.sc_capture_exact_duplicate),
            ("release_vs_creation_evidence", self.sc_release_vs_creation_evidence),
            ("release_vs_payment_evidence", self.sc_release_vs_payment_evidence),
            ("capture_vs_unresolved_review", self.sc_capture_vs_unresolved_review),
            ("capture_vs_gateway_uncertainty", self.sc_capture_vs_gateway_uncertainty),
            ("capture_vs_rejected_review", self.sc_capture_vs_rejected_review),
            ("hold_duplicate_flag_creation", self.sc_hold_duplicate_flag_creation),
            ("hold_vs_release_eligibility", self.sc_hold_vs_release_eligibility),
            ("hold_vs_fulfillment_eligibility", self.sc_hold_vs_fulfillment_eligibility),
            ("order_obs_three_orders_one_provider", self.sc_order_obs_three_orders_one_provider),
            ("payment_obs_three_providers_one_payment", self.sc_payment_obs_three_providers_one_payment),
            ("order_obs_one_order_multi_providers", self.sc_order_obs_one_order_multi_providers),
            ("payment_obs_overlapping_three_orders", self.sc_payment_obs_overlapping_three_orders),
            ("bind_vs_competing_order_claim", self.sc_bind_vs_competing_order_claim),
            ("mode_isolation_test_vs_live_same_id", self.sc_mode_isolation_test_vs_live_same_id),
            ("clear_fulfill_vs_new_conflict", self.sc_clear_fulfill_vs_new_conflict),
            ("release_auth_vs_capture", self.sc_release_auth_vs_capture),
            ("release_auth_vs_new_evidence", self.sc_release_auth_vs_new_evidence),
            ("clear_exact_duplicate", self.sc_clear_exact_duplicate),
            ("clear_competing_decisions", self.sc_clear_competing_decisions),
            ("clear_vs_independent_hold", self.sc_clear_vs_independent_hold),
            ("clear_vs_review_resolution", self.sc_clear_vs_review_resolution),
            ("fulfillment_vs_blocking_evidence", self.sc_fulfillment_vs_blocking_evidence),
            ("owner_release_exact_duplicate", self.sc_owner_release_exact_duplicate),
            ("transitive_conflict_vs_clearance", self.sc_transitive_conflict_vs_clearance),
            ("candidate_set_expansion_40001_retry", self.sc_candidate_set_expansion_40001_retry),
        ]
        require(len(scenarios) == len(set(name for name, _ in scenarios)) == 38, "scenario count")
        require({"sc_" + name for name, _ in scenarios} ==
                {key for key in dir(self) if key.startswith("sc_")}, "scenario omission")
        for name, fn in scenarios:
            self.name = name
            self.states = Counter()
            locks = 0
            for rb, count in [(True, self.rollback_runs), (False, self.commit_runs)]:
                for index in range(count):
                    self.rb, self.flip = rb, index >= count // 2 and not rb
                    self.orders = []
                    tag = "x" + uuid.uuid4().hex[:14]
                    previous = self.races
                    res, ok = fn(tag, rb, self.flip)
                    require(ok and self.races == previous + 1, (name, tag, rb, self.flip))
                    locks += int(res["locked"])
            total = self.rollback_runs + self.commit_runs
            require(locks == (0 if name.startswith("mode_isolation") else total), name)
            free = shutil.disk_usage(os.environ["CIRCLEUP_TEST_DATA"]).free
            require(free > 2**30, "disposable disk nearly full")
            print(name, self.commit_runs, self.rollback_runs, locks, dict(self.states), free, flush=True)
        require(self.races == 38 * (self.commit_runs + self.rollback_runs), "incomplete suite")
        require(self.deadlocks == self.fixture.query(
            "select deadlocks from pg_stat_database where datname=current_database()"), "deadlock detected")
        print("COMPLETED", self.races)
        return 0

    def sc_order_obs_exact_retry(self, tag, rb, flip):
        oid, onum, _ = self.make_order(tag)
        s = f"SELECT public.razorpay_record_order_observation('test','{onum}','order_{tag}','{onum}',1000,'INR','created','CREATE_RESPONSE','k_{tag}',{fp('11')},'CREATED_UNBOUND');"
        res = self.race(s, s, rb)
        if rb:
            return res, res["restored"]
        cnt = int(self.run_sql(f"SELECT count(*) FROM public.razorpay_evidence_observations WHERE claimed_order_id='{oid}';"))
        return res, cnt == 1

    def sc_order_obs_conflict_fingerprint(self, tag, rb, flip):
        oid, onum, _ = self.make_order(tag)
        s1 = f"SELECT public.razorpay_record_order_observation('test','{onum}','order_{tag}','{onum}',1000,'INR','created','CREATE_RESPONSE','k_{tag}',{fp('11')},'CREATED_UNBOUND');"
        s2 = f"SELECT public.razorpay_record_order_observation('test','{onum}','order_{tag}','{onum}',1000,'INR','created','CREATE_RESPONSE','k_{tag}',{fp('22')},'CREATED_UNBOUND');"
        res = self.race(s2 if flip else s1, s1 if flip else s2, rb)
        if rb:
            return res, res["restored"]
        cnt = int(self.run_sql(f"SELECT count(*) FROM public.razorpay_evidence_observations WHERE claimed_order_id='{oid}';"))
        return res, cnt == 2

    def sc_order_obs_cross_order_provider(self, tag, rb, flip):
        o1, n1, _ = self.make_order(tag + "1")
        o2, n2, _ = self.make_order(tag + "2")
        s1 = f"SELECT public.razorpay_record_order_observation('test','{n1}','order_{tag}','{n1}',1000,'INR','created','CREATE_RESPONSE','k1_{tag}',{fp('11')},'CREATED_UNBOUND');"
        s2 = f"SELECT public.razorpay_record_order_observation('test','{n2}','order_{tag}','{n2}',1000,'INR','created','CREATE_RESPONSE','k2_{tag}',{fp('22')},'RECONCILED');"
        res = self.race(s2 if flip else s1, s1 if flip else s2, rb)
        if rb:
            return res, res["restored"]
        conf = int(self.run_sql(f"SELECT count(*) FROM public.razorpay_claimed_associations WHERE claimed_order_id IN ('{o1}','{o2}') AND association_state='CONFLICT';"))
        return res, conf == 2

    def sc_bind_same_order_duplicate(self, tag, rb, flip):
        oid, onum, _ = self.make_order(tag)
        s = f"SELECT public.checkout_bind_razorpay('test','{onum}','order_{tag}');"
        res = self.race(s, s, rb)
        if rb:
            return res, res["restored"]
        return res, self.run_sql(f"SELECT razorpay_order_id FROM public.orders WHERE id='{oid}';") == f"order_{tag}"

    def sc_bind_cross_order_duplicate(self, tag, rb, flip):
        o1, n1, _ = self.make_order(tag + "1")
        o2, n2, _ = self.make_order(tag + "2")
        s1 = f"SELECT public.checkout_bind_razorpay('test','{n1}','order_{tag}');"
        s2 = f"SELECT public.checkout_bind_razorpay('test','{n2}','order_{tag}');"
        res = self.race(s2 if flip else s1, s1 if flip else s2, rb)
        if rb:
            return res, res["restored"]
        cnt = int(self.run_sql(f"SELECT count(*) FROM public.orders WHERE razorpay_order_id='order_{tag}';"))
        return res, cnt == 1

    def sc_bind_vs_order_evidence(self, tag, rb, flip):
        o1, n1, _ = self.make_order(tag + "1")
        o2, n2, _ = self.make_order(tag + "2")
        b = f"SELECT public.checkout_bind_razorpay('test','{n1}','order_{tag}');"
        e = f"SELECT public.razorpay_record_order_observation('test','{n2}','order_{tag}','{n2}',1000,'INR','created','CREATE_RESPONSE','k_{tag}',{fp('11')},'CREATED_UNBOUND');"
        res = self.race(e if flip else b, b if flip else e, rb)
        if rb:
            return res, res["restored"]
        bound = self.run_sql(f"SELECT coalesce(razorpay_order_id,'') FROM public.orders WHERE id='{o1}';")
        if bound == f"order_{tag}":
            return res, int(self.run_sql(f"SELECT count(*) FROM public.razorpay_review_cases WHERE order_id IN ('{o1}','{o2}') AND status='OPEN';")) >= 2
        return res, not bound and flip

    def sc_payment_obs_shared_identity(self, tag, rb, flip):
        o1, n1, _ = self.make_order(tag + "1", bind_provider=f"order_{tag}1")
        o2, n2, _ = self.make_order(tag + "2", bind_provider=f"order_{tag}2")
        s1 = f"SELECT public.razorpay_record_payment_observation('test','{n1}','order_{tag}1','pay_{tag}','order_{tag}1',1000,'INR','captured',true,'CAPTURE_RECONCILIATION','k1_{tag}',{fp('11')});"
        s2 = f"SELECT public.razorpay_record_payment_observation('test','{n2}','order_{tag}2','pay_{tag}','order_{tag}2',1000,'INR','captured',true,'CAPTURE_RECONCILIATION','k2_{tag}',{fp('22')});"
        res = self.race(s2 if flip else s1, s1 if flip else s2, rb)
        if rb:
            return res, res["restored"]
        conf = int(self.run_sql(f"SELECT count(*) FROM public.razorpay_claimed_associations WHERE claimed_order_id IN ('{o1}','{o2}') AND association_state='CONFLICT';"))
        return res, conf == 2

    def sc_payment_obs_multiple_captures(self, tag, rb, flip):
        oid, onum, _ = self.make_order(tag, bind_provider=f"order_{tag}")
        s1 = f"SELECT public.razorpay_record_payment_observation('test','{onum}','order_{tag}','pay_{tag}_1','order_{tag}',1000,'INR','captured',true,'CAPTURE_RECONCILIATION','k1_{tag}',{fp('11')});"
        s2 = f"SELECT public.razorpay_record_payment_observation('test','{onum}','order_{tag}','pay_{tag}_2','order_{tag}',1000,'INR','captured',true,'CAPTURE_RECONCILIATION','k2_{tag}',{fp('22')});"
        res = self.race(s2 if flip else s1, s1 if flip else s2, rb)
        if rb:
            return res, res["restored"]
        mc = int(self.run_sql(f"SELECT count(*) FROM public.razorpay_review_case_events e JOIN public.razorpay_review_cases c ON c.id=e.case_id WHERE c.order_id='{oid}' AND e.reason='MULTIPLE_CAPTURES';"))
        st = self.run_sql(f"SELECT association_state FROM public.razorpay_claimed_associations WHERE claimed_order_id='{oid}';")
        return res, mc == 1 and st == "CONFLICT"

    def _seed_open_case(self, onum: str, prov: str, tag: str) -> str:
        return self.run_sql(
            f"SELECT set_config('request.jwt.claim.role','service_role',false); "
            f"SELECT (public.razorpay_record_order_observation('test','{onum}','{prov}','{onum}',1000,'INR','created','CREATE_RESPONSE','init_{tag}',{fp('11')},'BIND_FAILED'))->>'caseId';"
        ).splitlines()[-1]

    def sc_resolve_stale_vs_new_evidence(self, tag, rb, flip):
        oid, onum, _ = self.make_order(tag, bind_provider=f"order_{tag}")
        cid = self._seed_open_case(onum, f"order_{tag}", tag)
        r_s = f"SELECT public.razorpay_resolve_review_case('{cid}','{self.owner}','rk_{tag}','ACKNOWLEDGE','Reviewed case','{{}}',{fp('33')},1);"
        e_s = f"SELECT public.razorpay_record_order_observation('test','{onum}','order_{tag}','{onum}',1000,'INR','created','CREATE_RESPONSE','new_{tag}',{fp('22')},'RECONCILED');"
        res = self.race(e_s if flip else r_s, r_s if flip else e_s, rb)
        if rb:
            return res, res["restored"]
        st = self.run_sql(f"SELECT status||':'||revision FROM public.razorpay_review_cases WHERE id='{cid}';")
        return res, st == ("OPEN:2" if flip else "RESOLVED:1")

    def sc_resolve_vs_conflict_retry(self, tag, rb, flip):
        oid, onum, _ = self.make_order(tag)
        self.run_sql(f"SELECT set_config('request.jwt.claim.role','service_role',false); SELECT public.razorpay_record_order_observation('test','{onum}','order_{tag}','{onum}',1000,'INR','created','CREATE_RESPONSE','kc_{tag}',{fp('11')},'CREATED_UNBOUND');")
        cid = self.run_sql(f"SELECT set_config('request.jwt.claim.role','service_role',false); SELECT (public.razorpay_record_order_observation('test','{onum}','order_{tag}','{onum}',1000,'INR','created','CREATE_RESPONSE','kc_{tag}',{fp('22')},'CREATED_UNBOUND'))->>'caseId';").splitlines()[-1]
        r_s = f"SELECT public.razorpay_resolve_review_case('{cid}','{self.owner}','rk_{tag}','ACKNOWLEDGE','Resolved conflict','{{}}',{fp('33')},1);"
        e_s = f"SELECT public.razorpay_record_order_observation('test','{onum}','order_{tag}','{onum}',1000,'INR','created','CREATE_RESPONSE','kc_{tag}',{fp('22')},'CREATED_UNBOUND');"
        res = self.race(e_s if flip else r_s, r_s if flip else e_s, rb)
        if rb:
            return res, res["restored"]
        obs_cnt = int(self.run_sql(f"SELECT count(*) FROM public.razorpay_evidence_observations WHERE claimed_order_id='{oid}';"))
        st = self.run_sql(f"SELECT status FROM public.razorpay_review_cases WHERE id='{cid}';")
        return res, obs_cnt == 2 and st == "RESOLVED"

    def sc_resolve_exact_duplicate(self, tag, rb, flip):
        oid, onum, _ = self.make_order(tag)
        cid = self._seed_open_case(onum, f"order_{tag}", tag)
        s = f"SELECT public.razorpay_resolve_review_case('{cid}','{self.owner}','rk_{tag}','ACKNOWLEDGE','Duplicate decision','{{}}',{fp('33')},1);"
        res = self.race(s, s, rb)
        if rb:
            return res, res["restored"]
        aud = int(self.run_sql(f"SELECT count(*) FROM public.activity_audit_logs WHERE table_name='RazorpayReview' AND record_id='{cid}';"))
        return res, aud == 1

    def sc_resolve_competing_decisions(self, tag, rb, flip):
        oid, onum, _ = self.make_order(tag)
        cid = self._seed_open_case(onum, f"order_{tag}", tag)
        s1 = f"SELECT public.razorpay_resolve_review_case('{cid}','{self.owner}','rk1_{tag}','ACKNOWLEDGE','Ack decision text','{{}}',{fp('33')},1);"
        s2 = f"SELECT public.razorpay_resolve_review_case('{cid}','{self.owner}','rk2_{tag}','REJECT','Rej decision text','{{}}',{fp('44')},1);"
        res = self.race(s2 if flip else s1, s1 if flip else s2, rb)
        if rb:
            return res, res["restored"]
        aud = int(self.run_sql(f"SELECT count(*) FROM public.activity_audit_logs WHERE table_name='RazorpayReview' AND record_id='{cid}';"))
        return res, aud == 1

    def sc_capture_exact_duplicate(self, tag, rb, flip):
        oid, onum, _ = self.make_order(tag, bind_provider=f"order_{tag}")
        s = f"SELECT public.checkout_record_razorpay('test','order_{tag}','pay_{tag}',1000,'payment.captured','evt_{tag}','{onum}',null);"
        res = self.race(s, s, rb)
        if rb:
            return res, res["restored"]
        return res, self.run_sql(
            f"select status,payment_status,amount_paid_paise,razorpay_payment_id,"
            f"(select count(*) from public.payment_records where order_id=o.id),"
            f"(select count(*) from public.checkout_gateway_events where event_id='evt_{tag}') "
            f"from public.orders o where id='{oid}'") == f"CONFIRMED|PAID|1000|pay_{tag}|1|1"

    def sc_release_vs_creation_evidence(self, tag, rb, flip):
        oid, onum, tok = self.make_order(tag, with_token=True)
        rel = f"SELECT public.checkout_release_denied_creation('test','{onum}','{tok}','{onum}','AUTHENTICATION_FAILED',0);"
        ev = f"SELECT public.razorpay_record_order_observation('test','{onum}','order_{tag}','{onum}',1000,'INR','created','CREATE_RESPONSE','k_{tag}',{fp('11')},'CREATED_UNBOUND');"
        res = self.race(ev if flip else rel, rel if flip else ev, rb)
        if rb:
            return res, res["restored"]
        ost = self.run_sql(f"SELECT status FROM public.orders WHERE id='{oid}';")
        rst = self.run_sql(f"SELECT status FROM public.inventory_reservations WHERE order_id='{oid}';")
        return res, (ost, rst) == (("PENDING", "HELD") if flip else ("CANCELLED", "RELEASED"))

    def sc_release_vs_payment_evidence(self, tag, rb, flip):
        oid, onum, tok = self.make_order(tag, with_token=True)
        rel = f"SELECT public.checkout_release_denied_creation('test','{onum}','{tok}','{onum}','AUTHENTICATION_FAILED',0);"
        ev = f"SELECT public.razorpay_record_payment_observation('test','{onum}','order_{tag}','pay_{tag}','order_{tag}',1000,'INR','captured',true,'SIGNED_WEBHOOK','kp_{tag}',{fp('11')});"
        res = self.race(ev if flip else rel, rel if flip else ev, rb)
        if rb:
            return res, res["restored"]
        ost = self.run_sql(f"SELECT status FROM public.orders WHERE id='{oid}';")
        oc = int(self.run_sql(f"SELECT count(*) FROM public.razorpay_review_cases WHERE order_id='{oid}' AND status='OPEN';"))
        return res, ost == ("PENDING" if flip else "CANCELLED") and oc == 1

    def sc_capture_vs_unresolved_review(self, tag, rb, flip):
        oid, onum, _ = self.make_order(tag, bind_provider=f"order_{tag}")
        cap = f"SELECT public.checkout_record_razorpay('test','order_{tag}','pay_{tag}',1000,'payment.captured','evt_{tag}','{onum}',null);"
        rev = f"SELECT public.razorpay_record_order_observation('test','{onum}','order_{tag}','{onum}',1000,'INR','created','CREATE_RESPONSE','k_{tag}',{fp('11')},'BIND_FAILED');"
        res = self.race(rev if flip else cap, cap if flip else rev, rb)
        if rb:
            return res, res["restored"]
        pcnt = int(self.run_sql(f"SELECT count(*) FROM public.payment_records WHERE order_id='{oid}' AND status='CAPTURED' AND NOT is_unresolved;"))
        reason = self.run_sql(f"SELECT coalesce(razorpay_review_reason,'') FROM public.orders WHERE id='{oid}';")
        summ = json.loads(self.run_sql(f"SELECT set_config('request.jwt.claim.role','service_role',false); SELECT public.admin_get_order_financial_summary('{oid}');").splitlines()[-1])
        return res, pcnt == 1 and reason == "UNCERTAIN" and summ["fulfillmentBlocked"] and summ["hasActiveHold"]

    def sc_capture_vs_gateway_uncertainty(self, tag, rb, flip):
        oid, onum, _ = self.make_order(tag, bind_provider=f"order_{tag}")
        flag = f"SELECT public.checkout_flag_razorpay_review('test','{onum}','UNCERTAIN');"
        cap = f"SELECT public.checkout_record_razorpay('test','order_{tag}','pay_{tag}',1000,'payment.captured','evt_{tag}','{onum}',null);"
        res = self.race(cap if flip else flag, flag if flip else cap, rb)
        if rb:
            return res, res["restored"]
        reason = self.run_sql(f"SELECT coalesce(razorpay_review_reason,'') FROM public.orders WHERE id='{oid}';")
        hcnt = int(self.run_sql(f"SELECT count(*) FROM public.razorpay_order_holds WHERE order_id='{oid}' AND hold_category='GATEWAY_REVIEW';"))
        if hcnt == 1:
            return res, reason == "UNCERTAIN" and self.run_sql(f"SELECT public.inventory_fulfillment_payment_verified('{oid}');") == "f"
        return res, flip and not reason and hcnt == 0

    def sc_capture_vs_rejected_review(self, tag, rb, flip):
        oid, onum, _ = self.make_order(tag, bind_provider=f"order_{tag}")
        cid = self._seed_open_case(onum, f"order_{tag}", tag)
        rej = f"SELECT public.razorpay_resolve_review_case('{cid}','{self.owner}','rj_{tag}','REJECT','Rejected bind failed','{{}}',{fp('33')},1);"
        cap = f"SELECT public.checkout_record_razorpay('test','order_{tag}','pay_{tag}',1000,'payment.captured','evt_{tag}','{onum}',null);"
        res = self.race(cap if flip else rej, rej if flip else cap, rb)
        if rb:
            return res, res["restored"]
        reason = self.run_sql(f"SELECT coalesce(razorpay_review_reason,'') FROM public.orders WHERE id='{oid}';")
        fv = self.run_sql(f"SELECT public.inventory_fulfillment_payment_verified('{oid}');")
        return res, reason == "UNCERTAIN" and fv == "f"

    def sc_hold_duplicate_flag_creation(self, tag, rb, flip):
        oid, onum, _ = self.make_order(tag)
        s = f"SELECT public.checkout_flag_razorpay_review('test','{onum}','UNCERTAIN');"
        res = self.race(s, s, rb)
        if rb:
            return res, res["restored"]
        cnt = int(self.run_sql(f"SELECT count(*) FROM public.razorpay_order_holds WHERE order_id='{oid}' AND hold_category='GATEWAY_REVIEW';"))
        return res, cnt == 1

    def sc_hold_vs_release_eligibility(self, tag, rb, flip):
        oid, onum, tok = self.make_order(tag, with_token=True)
        flag = f"SELECT public.checkout_flag_razorpay_review('test','{onum}','UNCERTAIN');"
        rel = f"SELECT public.checkout_release_denied_creation('test','{onum}','{tok}','{onum}','AUTHENTICATION_FAILED',0);"
        res = self.race(rel if flip else flag, flag if flip else rel, rb)
        if rb:
            return res, res["restored"]
        ost = self.run_sql(f"SELECT status FROM public.orders WHERE id='{oid}';")
        hcnt = int(self.run_sql(f"SELECT count(*) FROM public.razorpay_order_holds WHERE order_id='{oid}';"))
        return res, (ost, hcnt) == (("CANCELLED", 0) if flip else ("PENDING", 1))

    def sc_hold_vs_fulfillment_eligibility(self, tag, rb, flip):
        oid, onum, _ = self.make_order(tag, bind_provider=f"order_{tag}")
        self.run_sql(f"SELECT set_config('request.jwt.claim.role','service_role',false); SELECT public.checkout_record_razorpay('test','order_{tag}','pay_{tag}',1000,'payment.captured','evt_{tag}','{onum}',null);")
        flag_like = f"SELECT public.razorpay_record_order_observation('test','{onum}','order_{tag}','{onum}',1000,'INR','created','CREATE_RESPONSE','hf_{tag}',{fp('11')},'BIND_FAILED');"
        chk = f"SELECT public.admin_get_order_financial_summary(id) FROM public.orders WHERE id='{oid}' FOR UPDATE;"
        res = self.race(chk if flip else flag_like, flag_like if flip else chk, rb)
        if rb:
            return res, res["restored"]
        fv_after = self.run_sql(f"SELECT public.inventory_fulfillment_payment_verified('{oid}');")
        return res, fv_after == "f"

    def sc_order_obs_three_orders_one_provider(self, tag, rb, flip):
        # G: Three internal orders claiming one provider ID (3 sessions).
        o1, n1, _ = self.make_order(tag + "1")
        o2, n2, _ = self.make_order(tag + "2")
        o3, n3, _ = self.make_order(tag + "3")
        s1 = f"SELECT public.razorpay_record_order_observation('test','{n1}','order_{tag}','{n1}',1000,'INR','created','CREATE_RESPONSE','g1_{tag}',{fp('11')},'CREATED_UNBOUND');"
        s2 = f"SELECT public.razorpay_record_order_observation('test','{n2}','order_{tag}','{n2}',1000,'INR','created','CREATE_RESPONSE','g2_{tag}',{fp('22')},'CREATED_UNBOUND');"
        s3 = f"SELECT public.razorpay_record_order_observation('test','{n3}','order_{tag}','{n3}',1000,'INR','created','CREATE_RESPONSE','g3_{tag}',{fp('33')},'CREATED_UNBOUND');"
        res = self.race3(s3 if flip else s1, s2, s1 if flip else s3, rb)
        if rb:
            return res, res["restored"]
        expected = 3
        conf = int(self.run_sql(f"SELECT count(*) FROM public.razorpay_claimed_associations WHERE claimed_order_id IN ('{o1}','{o2}','{o3}') AND association_state='CONFLICT';"))
        return res, conf == expected

    def sc_payment_obs_three_providers_one_payment(self, tag, rb, flip):
        # H: Three provider orders sharing one payment ID across three orders (3 sessions).
        o1, n1, _ = self.make_order(tag + "1", bind_provider=f"order_{tag}1")
        o2, n2, _ = self.make_order(tag + "2", bind_provider=f"order_{tag}2")
        o3, n3, _ = self.make_order(tag + "3", bind_provider=f"order_{tag}3")
        s1 = f"SELECT public.razorpay_record_payment_observation('test','{n1}','order_{tag}1','pay_{tag}','order_{tag}1',1000,'INR','captured',true,'CAPTURE_RECONCILIATION','h1_{tag}',{fp('11')});"
        s2 = f"SELECT public.razorpay_record_payment_observation('test','{n2}','order_{tag}2','pay_{tag}','order_{tag}2',1000,'INR','captured',true,'CAPTURE_RECONCILIATION','h2_{tag}',{fp('22')});"
        s3 = f"SELECT public.razorpay_record_payment_observation('test','{n3}','order_{tag}3','pay_{tag}','order_{tag}3',1000,'INR','captured',true,'CAPTURE_RECONCILIATION','h3_{tag}',{fp('33')});"
        res = self.race3(s3 if flip else s1, s2, s1 if flip else s3, rb)
        if rb:
            return res, res["restored"]
        expected = 3
        conf = int(self.run_sql(f"SELECT count(*) FROM public.razorpay_claimed_associations WHERE claimed_order_id IN ('{o1}','{o2}','{o3}') AND association_state='CONFLICT';"))
        return res, conf == expected

    def sc_order_obs_one_order_multi_providers(self, tag, rb, flip):
        # I: One internal order claiming two provider IDs concurrently (R-15 bidirectional).
        oid, onum, _ = self.make_order(tag)
        s1 = f"SELECT public.razorpay_record_order_observation('test','{onum}','order_{tag}x','{onum}',1000,'INR','created','CREATE_RESPONSE','i1_{tag}',{fp('11')},'CREATED_UNBOUND');"
        s2 = f"SELECT public.razorpay_record_order_observation('test','{onum}','order_{tag}y','{onum}',1000,'INR','created','CREATE_RESPONSE','i2_{tag}',{fp('22')},'CREATED_UNBOUND');"
        res = self.race(s2 if flip else s1, s1 if flip else s2, rb)
        if rb:
            return res, res["restored"]
        conf = int(self.run_sql(f"SELECT count(*) FROM public.razorpay_claimed_associations WHERE claimed_order_id='{oid}' AND association_state='CONFLICT';"))
        return res, conf == 2

    def sc_payment_obs_overlapping_three_orders(self, tag, rb, flip):
        # J: Overlapping payment-order mismatch across three orders (R-17 credible captured).
        o1, n1, _ = self.make_order(tag + "1", bind_provider=f"order_{tag}1")
        o2, n2, _ = self.make_order(tag + "2", bind_provider=f"order_{tag}2")
        o3, n3, _ = self.make_order(tag + "3", bind_provider=f"order_{tag}3")
        s1 = f"SELECT public.razorpay_record_payment_observation('test','{n1}','order_{tag}1','pay_{tag}','order_{tag}2',1000,'INR','captured',true,'SIGNED_WEBHOOK','j1_{tag}',{fp('11')});"
        s2 = f"SELECT public.razorpay_record_payment_observation('test','{n2}','order_{tag}2','pay_{tag}','order_{tag}3',1000,'INR','captured',true,'SIGNED_WEBHOOK','j2_{tag}',{fp('22')});"
        res = self.race(s2 if flip else s1, s1 if flip else s2, rb)
        if rb:
            return res, res["restored"]
        oc = int(self.run_sql(f"SELECT count(*) FROM public.razorpay_review_cases WHERE order_id IN ('{o1}','{o2}','{o3}') AND status='OPEN';"))
        return res, oc >= 2

    def sc_bind_vs_competing_order_claim(self, tag, rb, flip):
        # N: Authoritative binding A->Y racing competing unbound observation A->X.
        oid, onum, _ = self.make_order(tag)
        b = f"SELECT public.checkout_bind_razorpay('test','{onum}','order_{tag}y');"
        e = f"SELECT public.razorpay_record_order_observation('test','{onum}','order_{tag}x','{onum}',1000,'INR','created','CREATE_RESPONSE','n_{tag}',{fp('11')},'CREATED_UNBOUND');"
        res = self.race(e if flip else b, b if flip else e, rb)
        if rb:
            return res, res["restored"]
        bound = self.run_sql(f"SELECT coalesce(razorpay_order_id,'') FROM public.orders WHERE id='{oid}';")
        if bound == f"order_{tag}y":
            # Binding won first -> observation A->X MUST conflict & open review.
            return res, int(self.run_sql(f"SELECT count(*) FROM public.razorpay_review_cases WHERE order_id='{oid}' AND status='OPEN';")) == 1
        # Observation won first -> binding MUST have been rejected, leaving razorpay_order_id NULL.
        return res, bound == ""

    def sc_mode_isolation_test_vs_live_same_id(self, tag, rb, flip):
        # P: Test and Live observations with identical provider order ID do not contaminate one another.
        ot, nt, _ = self.make_order(tag + "t", bind_provider=f"order_{tag}")
        ol, nl, _ = self.make_order(tag + "l")
        self.run_sql(f"UPDATE public.orders SET razorpay_mode='live' WHERE id='{ol}';")
        st = f"SELECT public.razorpay_record_order_observation('test','{nt}','order_{tag}','{nt}',1000,'INR','created','CREATE_RESPONSE','pt_{tag}',{fp('11')},'CREATED_UNBOUND');"
        sl = f"SELECT public.razorpay_record_order_observation('live','{nl}','order_{tag}','{nl}',1000,'INR','created','CREATE_RESPONSE','pl_{tag}',{fp('22')},'CREATED_UNBOUND');"
        res = self.race(sl if flip else st, st if flip else sl, rb)
        if rb:
            return res, res["restored"]
        # Disconnected modes -> ZERO open review cases on either order!
        oc = int(self.run_sql(f"SELECT count(*) FROM public.razorpay_review_cases WHERE order_id IN ('{ot}','{ol}') AND status='OPEN';"))
        return res, oc == 0

    def _seed_cleared_paid_ready(self, tag: str):
        oid, onum, _ = self.make_order(tag, bind_provider=f"order_{tag}")
        self.run_sql(f"SELECT set_config('request.jwt.claim.role','service_role',false); SELECT public.razorpay_record_order_observation('test','{onum}','order_{tag}','{onum}',1000,'INR','created','CREATE_RESPONSE','cp1_{tag}',{fp('11')},'CREATED_UNBOUND');")
        cid = self.run_sql(f"SELECT set_config('request.jwt.claim.role','service_role',false); SELECT (public.razorpay_record_order_observation('test','{onum}','order_{tag}','{onum}',1000,'INR','created','CREATE_RESPONSE','cp1_{tag}',{fp('22')},'CREATED_UNBOUND'))->>'caseId';").splitlines()[-1]
        self.run_sql(f"SELECT set_config('request.jwt.claim.role','service_role',false); SELECT public.razorpay_resolve_review_case('{cid}','{self.owner}','ack_{tag}','ACKNOWLEDGE','Ack for clearance race','{{}}',{fp('33')},1);")
        self.run_sql(f"SELECT set_config('request.jwt.claim.role','service_role',false); SELECT public.checkout_record_razorpay('test','order_{tag}','pay_{tag}',1000,'payment.captured','evt_{tag}','{onum}',null);")
        hids = self.run_sql(f"SELECT public.razorpay_active_hold_ids('{oid}',null)::text;")
        rev = self.run_sql(f"SELECT public.razorpay_order_hold_revision('{oid}');")
        return oid, onum, hids, rev

    def _seed_unpaid_release_ready(self, tag: str):
        oid, onum, _ = self.make_order(tag)
        cid = self.run_sql(f"SELECT set_config('request.jwt.claim.role','service_role',false); SELECT (public.razorpay_record_order_observation('test','{onum}','order_{tag}','{onum}',1000,'INR','created','ORDER_ID_RECONCILIATION','ur_{tag}',{fp('11')},'BIND_FAILED'))->>'caseId';").splitlines()[-1]
        self.run_sql(f"SELECT set_config('request.jwt.claim.role','service_role',false); SELECT public.razorpay_resolve_review_case('{cid}','{self.owner}','uack_{tag}','ACKNOWLEDGE','Ack unpaid order race','{{}}',{fp('22')},1);")
        hids = self.run_sql(f"SELECT public.razorpay_active_hold_ids('{oid}',null)::text;")
        rev = self.run_sql(f"SELECT public.razorpay_order_hold_revision('{oid}');")
        return oid, onum, hids, rev

    def sc_clear_fulfill_vs_new_conflict(self, tag, rb, flip):
        oid, onum, hids, rev = self._seed_cleared_paid_ready(tag)
        clr = f"SELECT public.razorpay_owner_clear_fulfillment('{oid}','test','{self.owner}','{hids}'::uuid[],{rev},'ck_{tag}','Cleared paid order race','{{}}',{fp('44')});"
        ev = f"SELECT public.razorpay_record_order_observation('test','{onum}','order_{tag}new','{onum}',1000,'INR','created','CREATE_RESPONSE','inv_{tag}',{fp('55')},'CREATED_UNBOUND');"
        res = self.race(ev if flip else clr, clr if flip else ev, rb)
        if rb:
            return res, res["restored"]
        fv = self.run_sql(f"SELECT public.inventory_fulfillment_payment_verified('{oid}');")
        return res, fv == "f"

    def sc_release_auth_vs_capture(self, tag, rb, flip):
        oid, onum, hids, rev = self._seed_unpaid_release_ready(tag)
        self.run_sql(f"UPDATE public.orders SET razorpay_order_id='order_{tag}' WHERE id='{oid}';")
        rel = f"SELECT public.razorpay_owner_release_unpaid_order('{oid}','test','{self.owner}','{hids}'::uuid[],{rev},'rk_{tag}','Release vs capture race','{{\"providerConfirmedUnpaid\":true}}',{fp('44')});"
        cap = f"SELECT public.checkout_record_razorpay('test','order_{tag}','pay_{tag}',1000,'payment.captured','evt_{tag}','{onum}',null);"
        res = self.race(cap if flip else rel, rel if flip else cap, rb)
        if rb:
            return res, res["restored"]
        ost = self.run_sql(f"SELECT status FROM public.orders WHERE id='{oid}';")
        pcnt = int(self.run_sql(f"SELECT count(*) FROM public.payment_records WHERE order_id='{oid}';"))
        return res, ost == "CONFIRMED" and pcnt == 1

    def sc_release_auth_vs_new_evidence(self, tag, rb, flip):
        oid, onum, hids, rev = self._seed_unpaid_release_ready(tag)
        rel = f"SELECT public.razorpay_owner_release_unpaid_order('{oid}','test','{self.owner}','{hids}'::uuid[],{rev},'rk_{tag}','Release vs evidence race','{{\"providerConfirmedUnpaid\":true}}',{fp('44')});"
        ev = f"SELECT public.razorpay_record_payment_observation('test','{onum}','order_{tag}','pay_{tag}','order_{tag}',1000,'INR','captured',true,'SIGNED_WEBHOOK','ev_{tag}',{fp('55')});"
        res = self.race(ev if flip else rel, rel if flip else ev, rb)
        if rb:
            return res, res["restored"]
        ost = self.run_sql(f"SELECT status FROM public.orders WHERE id='{oid}';")
        oc = int(self.run_sql(f"SELECT count(*) FROM public.razorpay_review_cases WHERE order_id='{oid}' AND status='OPEN';"))
        return res, ost == "PENDING" and oc == 1

    def sc_clear_exact_duplicate(self, tag, rb, flip):
        oid, onum, hids, rev = self._seed_cleared_paid_ready(tag)
        s = f"SELECT public.razorpay_owner_clear_fulfillment('{oid}','test','{self.owner}','{hids}'::uuid[],{rev},'ck_{tag}','Duplicate clearance race','{{}}',{fp('44')});"
        res = self.race(s, s, rb)
        if rb:
            return res, res["restored"]
        aud = int(self.run_sql(f"SELECT count(*) FROM public.activity_audit_logs WHERE table_name='RazorpayHoldClearance' AND record_id='{oid}';"))
        return res, aud == 1

    def sc_clear_competing_decisions(self, tag, rb, flip):
        oid, onum, hids, rev = self._seed_cleared_paid_ready(tag)
        s1 = f"SELECT public.razorpay_owner_clear_fulfillment('{oid}','test','{self.owner}','{hids}'::uuid[],{rev},'ck_{tag}','Decision one text ok','{{\"v\":1}}',{fp('44')});"
        s2 = f"SELECT public.razorpay_owner_clear_fulfillment('{oid}','test','{self.owner}','{hids}'::uuid[],{rev},'ck_{tag}','Decision two text ok','{{\"v\":2}}',{fp('55')});"
        res = self.race(s2 if flip else s1, s1 if flip else s2, rb)
        if rb:
            return res, res["restored"]
        aud = int(self.run_sql(f"SELECT count(*) FROM public.activity_audit_logs WHERE table_name='RazorpayHoldClearance' AND record_id='{oid}';"))
        return res, aud == 1

    def sc_clear_vs_independent_hold(self, tag, rb, flip):
        oid, onum, hids, rev = self._seed_cleared_paid_ready(tag)
        clr = f"SELECT public.razorpay_owner_clear_fulfillment('{oid}','test','{self.owner}','{hids}'::uuid[],{rev},'ck_{tag}','Clear vs independent hold','{{}}',{fp('44')});"
        ind = f"UPDATE public.orders SET is_reservation_held=true, reservation_held_reason='INDEP_HOLD' WHERE id='{oid}';"
        res = self.race(ind if flip else clr, clr if flip else ind, rb)
        if rb:
            return res, res["restored"]
        fv = self.run_sql(f"SELECT public.inventory_fulfillment_payment_verified('{oid}');")
        return res, fv == "f"

    def sc_clear_vs_review_resolution(self, tag, rb, flip):
        oid, onum, _ = self.make_order(tag, bind_provider=f"order_{tag}")
        cid = self._seed_open_case(onum, f"order_{tag}", tag)
        self.run_sql(f"SELECT set_config('request.jwt.claim.role','service_role',false); SELECT public.checkout_record_razorpay('test','order_{tag}','pay_{tag}',1000,'payment.captured','evt_{tag}','{onum}',null);")
        hids = self.run_sql(f"SELECT public.razorpay_active_hold_ids('{oid}',null)::text;")
        rev = self.run_sql(f"SELECT public.razorpay_order_hold_revision('{oid}');")
        rslv = f"SELECT public.razorpay_resolve_review_case('{cid}','{self.owner}','ra_{tag}','ACKNOWLEDGE','Ack during clearance race','{{}}',{fp('33')},1);"
        clr = f"SELECT public.razorpay_owner_clear_fulfillment('{oid}','test','{self.owner}','{hids}'::uuid[],{rev},'ck_{tag}','Clear vs resolution race','{{}}',{fp('44')});"
        res = self.race(clr if flip else rslv, rslv if flip else clr, rb)
        if rb:
            return res, res["restored"]
        st = self.run_sql(f"SELECT status FROM public.razorpay_review_cases WHERE id='{cid}';")
        return res, st == "RESOLVED"

    def sc_fulfillment_vs_blocking_evidence(self, tag, rb, flip):
        oid, onum, hids, rev = self._seed_cleared_paid_ready(tag)
        self.run_sql(f"SELECT set_config('request.jwt.claim.role','service_role',false); SELECT public.razorpay_owner_clear_fulfillment('{oid}','test','{self.owner}','{hids}'::uuid[],{rev},'ck_{tag}','Pre-cleared order race','{{}}',{fp('44')});")
        chk = f"SELECT public.admin_get_order_financial_summary(id) FROM public.orders WHERE id='{oid}' FOR UPDATE;"
        ev = f"SELECT public.razorpay_record_order_observation('test','{onum}','order_{tag}blk','{onum}',1000,'INR','created','CREATE_RESPONSE','fb_{tag}',{fp('55')},'CREATED_UNBOUND');"
        res = self.race(ev if flip else chk, chk if flip else ev, rb)
        if rb:
            return res, res["restored"]
        fv_after = self.run_sql(f"SELECT public.inventory_fulfillment_payment_verified('{oid}');")
        return res, fv_after == "f"

    def sc_owner_release_exact_duplicate(self, tag, rb, flip):
        oid, onum, hids, rev = self._seed_unpaid_release_ready(tag)
        s = f"SELECT public.razorpay_owner_release_unpaid_order('{oid}','test','{self.owner}','{hids}'::uuid[],{rev},'rk_{tag}','Duplicate release race','{{\"providerConfirmedUnpaid\":true}}',{fp('44')});"
        res = self.race(s, s, rb)
        if rb:
            return res, res["restored"]
        rel_mv = int(self.run_sql(f"SELECT count(*) FROM public.inventory_movements WHERE order_id='{oid}' AND movement_type='RELEASE';"))
        return res, rel_mv == 0 and self.run_sql(f"select status from public.inventory_reservations where order_id='{oid}'") == "HELD"

    def sc_transitive_conflict_vs_clearance(self, tag, rb, flip):
        oid, onum, hids, rev = self._seed_cleared_paid_ready(tag)
        o2, n2, _ = self.make_order(tag + "2")
        clr = f"SELECT public.razorpay_owner_clear_fulfillment('{oid}','test','{self.owner}','{hids}'::uuid[],{rev},'ck_{tag}','Clear vs transitive conflict','{{}}',{fp('44')});"
        ev = f"SELECT public.razorpay_record_order_observation('test','{n2}','order_{tag}','{n2}',1000,'INR','created','RECEIPT_RECONCILIATION','tc_{tag}',{fp('66')},'RECONCILED');"
        res = self.race(ev if flip else clr, clr if flip else ev, rb)
        if rb:
            return res, res["restored"]
        fv = self.run_sql(f"SELECT public.inventory_fulfillment_payment_verified('{oid}');")
        return res, fv == "f"

    def sc_candidate_set_expansion_40001_retry(self, tag, rb, flip):
        o1, n1, _ = self.make_order(tag + "a")
        o2, n2, _ = self.make_order(tag + "b")
        writer = f"UPDATE public.orders SET razorpay_order_id=case when id='{o2}' then 'order_{tag}' else razorpay_order_id end, updated_at=now() WHERE id in ('{o1}','{o2}');"
        evidence = f"SELECT public.razorpay_record_order_observation('test','{n1}','order_{tag}','{n1}',1000,'INR','created','CREATE_RESPONSE','k_{tag}',{fp('11')},'CREATED_UNBOUND');"
        res = self.race(writer, evidence, rb)
        if rb:
            return res, res["restored"]
        return res, self.run_sql(f"select count(*) from public.razorpay_review_cases where order_id in ('{o1}','{o2}') and status='OPEN'") == '2'


def self_test():
    cases = [
        lambda: expect("00000", "", ("23505", "duplicate")),
        lambda: expect("40001", "unrelated", ("40001", "CANDIDATE_SET_CHANGED")),
        lambda: expect("40P01", "deadlock", OK),
        lambda: require("before" == "after", "rollback"),
        lambda: require(0 == 25, "missing locks"),
        lambda: require(949 == 950, "missing race"),
    ]
    for case in cases:
        try:
            case()
        except RuntimeError:
            continue
        raise RuntimeError("negative control accepted")
    print("Negative controls passed", len(cases))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--psql", default=None)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, required=True)
    ap.add_argument("--user", default="postgres")
    ap.add_argument("--db", required=True)
    ap.add_argument("--expect-db", required=True, help="Explicit database identity confirmation")
    ap.add_argument("--disposable", action="store_true", required=True, help="Confirm target database is disposable")
    ap.add_argument("--commit-runs", type=int, default=20)
    ap.add_argument("--rollback-runs", type=int, default=5)
    args = ap.parse_args()
    if args.db != args.expect_db:
        raise SystemExit(f"--db ({args.db!r}) does not match --expect-db ({args.expect_db!r})")
    self_test()
    require(args.commit_runs >= 20 and args.rollback_runs >= 5, "incomplete requested suite")
    h = Harness(find_psql(args.psql), args.host, args.port, args.user, args.db, args.commit_runs, args.rollback_runs)
    try:
        return h.run_all()
    finally:
        h.close()


if __name__ == "__main__":
    sys.exit(main())
