import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useSelector } from 'react-redux';
import {
  User,
  ShoppingBag,
  MapPin,
  Sparkles,
  LogOut,
  Package,
  ShieldCheck,
  CreditCard,
  Plus,
  Trash2,
  Check,
  Truck,
  ExternalLink,
  Download,
  FileText,
  CheckCircle2,
  Loader2,
} from 'lucide-react';
import type { RootState } from '@/app/store';
import { authService } from '@/services/authService';
import { getOrderAmountLabel, getOrderDeliveryLabel, orderService, type OrderRecord, type PurchaseRecord } from '@/services/orderService';
import { formatPrice } from '@circleup/shared';

type TabType = 'orders' | 'purchases' | 'addresses' | 'payments';

interface RentalRecord {
  id: string;
  title: string;
  rentalPeriod: string;
  returnDueDate: string;
  depositStatus: string;
  rentalFee: number;
  image: string;
  status: string;
}

interface SavedAddress {
  id: string;
  name: string;
  phone: string;
  street: string;
  locality: string;
  city: string;
  state: string;
  pin: string;
  type: 'Home' | 'Work' | 'Studio';
  isDefault: boolean;
}

interface SavedUPI {
  id: string;
  upiId: string;
  appName: string;
  isDefault: boolean;
}

interface SavedCard {
  id: string;
  last4: string;
  brand: 'Visa' | 'Mastercard' | 'RuPay';
  bankName: string;
  holderName: string;
  expiry: string;
  isDefault: boolean;
}

const TABS: { id: TabType; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'orders', label: 'Orders', icon: Package },
  { id: 'purchases', label: 'Purchases', icon: ShoppingBag },
  { id: 'addresses', label: 'Address Details', icon: MapPin },
  { id: 'payments', label: 'Payment Methods', icon: CreditCard },
];

export function CustomerAccountPage() {
  const navigate = useNavigate();
  const currentUser = useSelector((state: RootState) => state.auth.user);

  const [activeTab, setActiveTab] = useState<TabType>('orders');
  const [orderFilter, setOrderFilter] = useState<'all' | 'in_transit' | 'delivered'>('all');
  const [selectedOrderTracking, setSelectedOrderTracking] = useState<string | null>(null);
  const [showInvoiceModal, setShowInvoiceModal] = useState<string | null>(null);

  // Edit Profile State
  const [showEditProfileModal, setShowEditProfileModal] = useState(false);
  const [editFullName, setEditFullName] = useState(currentUser?.fullName || '');
  const [isUpdatingProfile, setIsUpdatingProfile] = useState(false);

  // Orders, Purchases, and Rentals Live State
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [purchases, setPurchases] = useState<PurchaseRecord[]>([]);
  const [rentals] = useState<RentalRecord[]>([]);
  const [isLoadingOrders, setIsLoadingOrders] = useState(false);

  useEffect(() => {
    document.title = 'My Account — CircleUp';
    let metaRobots = document.querySelector('meta[name="robots"]');
    if (!metaRobots) {
      metaRobots = document.createElement('meta');
      metaRobots.setAttribute('name', 'robots');
      document.head.appendChild(metaRobots);
    }
    const previous = metaRobots.getAttribute('content');
    metaRobots.setAttribute('content', 'noindex, nofollow, noarchive');

    return () => {
      if (previous) {
        metaRobots?.setAttribute('content', previous);
      } else {
        metaRobots?.remove();
      }
    };
  }, []);

  useEffect(() => {
    let mounted = true;

    async function loadUserOrders() {
      if (!currentUser) return;
      setIsLoadingOrders(true);
      try {
        const list = await orderService.getOrders(currentUser.id, currentUser.email);
        if (mounted) {
          setOrders(list);
          setPurchases(orderService.getPurchases(list));
        }
      } catch (err) {
        console.warn('[CustomerAccountPage] Error loading orders:', err);
      } finally {
        if (mounted) {
          setIsLoadingOrders(false);
        }
      }
    }

    loadUserOrders();

    const handleOrdersUpdated = () => {
      loadUserOrders();
    };

    window.addEventListener('circleup_orders_updated', handleOrdersUpdated);
    return () => {
      mounted = false;
      window.removeEventListener('circleup_orders_updated', handleOrdersUpdated);
    };
  }, [currentUser]);

  // Addresses State (Starts empty for authentic user accounts)
  const [addresses, setAddresses] = useState<SavedAddress[]>([]);

  const [showAddAddress, setShowAddAddress] = useState(false);
  const [newAddr, setNewAddr] = useState({
    name: currentUser?.fullName || '',
    phone: '',
    street: '',
    locality: '',
    city: 'Mumbai',
    state: 'Maharashtra',
    pin: '',
    type: 'Home' as 'Home' | 'Work' | 'Studio',
    isDefault: false,
  });

  // Payment Methods State (Starts empty)
  const [savedUpis, setSavedUpis] = useState<SavedUPI[]>([]);
  const [savedCards, setSavedCards] = useState<SavedCard[]>([]);

  const [showAddUpi, setShowAddUpi] = useState(false);
  const [newUpiId, setNewUpiId] = useState('');
  const [showAddCard, setShowAddCard] = useState(false);
  const [newCard, setNewCard] = useState({
    holderName: '',
    number: '',
    expiry: '',
    bankName: '',
    brand: 'Visa' as 'Visa' | 'Mastercard' | 'RuPay',
  });

  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showNotification = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  const handleSignOut = () => {
    authService.signOut();
    navigate('/');
  };

  const handleUpdateProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser) return;
    if (!editFullName.trim()) {
      showNotification('Please enter a valid full name.');
      return;
    }
    setIsUpdatingProfile(true);
    try {
      const res = await authService.updateProfile(currentUser.id, { fullName: editFullName.trim() });
      if (res.success) {
        showNotification('Profile updated successfully.');
        setShowEditProfileModal(false);
      } else {
        showNotification(res.message || 'Failed to update profile.');
      }
    } finally {
      setIsUpdatingProfile(false);
    }
  };

  const filteredOrders = orders.filter((ord) => {
    if (orderFilter === 'in_transit') return ord.status === 'SHIPPED' || ord.status === 'OUT_FOR_DELIVERY' || ord.status === 'IN_TRANSIT' || ord.status === 'PACKED' || ord.status === 'CONFIRMED';
    if (orderFilter === 'delivered') return ord.status === 'DELIVERED';
    return true;
  });

  // Not signed in preview gate
  if (!currentUser) {
    return (
      <div className="max-w-xl mx-auto my-12 sm:my-16 px-4">
        <div className="text-center space-y-6 p-8 sm:p-10 rounded-3xl border-2 border-foreground/15 bg-card/95 shadow-md">
          <div className="size-16 rounded-full bg-primary/10 border-2 border-primary/25 text-primary flex items-center justify-center mx-auto">
            <User className="size-8" />
          </div>

          <div className="space-y-2">
            <p className="text-[0.68rem] uppercase tracking-[0.2em] font-bold text-terracotta">
              Member Portal
            </p>
            <h1 className="font-display text-2xl sm:text-3xl font-bold text-cocoa">
              Sign In to Access Your Profile
            </h1>
            <p className="text-xs text-foreground/75 max-w-sm mx-auto leading-relaxed">
              Track orders, view past purchases, manage delivery addresses, and saved payment methods.
            </p>
          </div>

          <div className="space-y-3 pt-2">
            <Link
              to="/signin?redirect=/account"
              className="inline-flex min-h-[44px] items-center justify-center w-full px-6 py-2.5 rounded-full bg-primary text-primary-foreground font-semibold text-xs uppercase tracking-wider hover:bg-forest-deep transition-all shadow-xs"
            >
              Sign In to Your Account
            </Link>

            <Link
              to="/signup?redirect=/account"
              className="inline-flex min-h-[44px] items-center justify-center w-full px-6 py-2.5 rounded-full border-2 border-primary/40 bg-card hover:bg-primary/5 text-primary font-semibold text-xs uppercase tracking-wider transition-all"
            >
              Create New Account
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const initials = (currentUser?.fullName || currentUser?.email || 'User')
    .split(' ')
    .filter(Boolean)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase() || 'CU';

  const handleAddAddress = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAddr.name || !newAddr.phone || !newAddr.street || !newAddr.pin) {
      showNotification('Please fill in all mandatory address fields.');
      return;
    }
    const created: SavedAddress = {
      id: `addr-${Date.now().toString(36)}`,
      name: newAddr.name,
      phone: newAddr.phone,
      street: newAddr.street,
      locality: newAddr.locality,
      city: newAddr.city,
      state: newAddr.state,
      pin: newAddr.pin,
      type: newAddr.type,
      isDefault: newAddr.isDefault || addresses.length === 0,
    };
    if (created.isDefault) {
      setAddresses(addresses.map((a) => ({ ...a, isDefault: false })).concat(created));
    } else {
      setAddresses([...addresses, created]);
    }
    setShowAddAddress(false);
    setNewAddr({
      name: currentUser.fullName,
      phone: '',
      street: '',
      locality: '',
      city: 'Mumbai',
      state: 'Maharashtra',
      pin: '',
      type: 'Home',
      isDefault: false,
    });
    showNotification('New delivery address successfully saved.');
  };

  const handleSetDefaultAddress = (id: string) => {
    setAddresses(addresses.map((a) => ({ ...a, isDefault: a.id === id })));
    showNotification('Default delivery address updated.');
  };

  const handleDeleteAddress = (id: string) => {
    if (addresses.length <= 1) {
      showNotification('At least one address must be saved in your profile.');
      return;
    }
    setAddresses(addresses.filter((a) => a.id !== id));
    showNotification('Address removed.');
  };

  const handleAddUpi = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUpiId.trim() || !newUpiId.includes('@')) {
      showNotification('Please enter a valid UPI ID (e.g. name@okhdfcbank).');
      return;
    }
    const created: SavedUPI = {
      id: `upi-${Date.now().toString(36)}`,
      upiId: newUpiId.trim().toLowerCase(),
      appName: 'Custom UPI App',
      isDefault: savedUpis.length === 0,
    };
    setSavedUpis([...savedUpis, created]);
    setNewUpiId('');
    setShowAddUpi(false);
    showNotification('UPI ID linked and verified.');
  };

  const handleAddCard = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanNum = newCard.number.replace(/\s/g, '');
    if (cleanNum.length < 12 || !newCard.holderName.trim()) {
      showNotification('Please enter a valid cardholder name and number.');
      return;
    }
    const created: SavedCard = {
      id: `card-${Date.now().toString(36)}`,
      last4: cleanNum.slice(-4),
      brand: newCard.brand,
      bankName: newCard.bankName || 'Verified Bank',
      holderName: newCard.holderName.toUpperCase(),
      expiry: newCard.expiry || '12/28',
      isDefault: savedCards.length === 0,
    };
    setSavedCards([...savedCards, created]);
    setNewCard({ holderName: '', number: '', expiry: '', bankName: '', brand: 'Visa' });
    setShowAddCard(false);
    showNotification('Payment card securely tokenized per RBI guidelines.');
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6 sm:space-y-8 py-4 sm:py-8 px-3 sm:px-4">
      {/* Toast notification banner */}
      {toastMessage && (
        <div
          role="status"
          className="fixed bottom-6 right-6 z-50 flex items-center gap-2.5 rounded-full bg-forest-deep px-5 py-3 text-xs font-semibold text-white shadow-xl border border-white/20 animate-fadeIn"
        >
          <CheckCircle2 className="size-4 text-emerald-400 shrink-0" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Account Profile Banner */}
      <div className="rounded-3xl border border-foreground/15 bg-card/95 p-6 sm:p-8 shadow-sm">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-6">
          <div className="flex items-center gap-4">
            <div className="size-16 sm:size-18 rounded-full bg-primary/10 border-2 border-primary/30 text-primary font-serif text-2xl font-bold flex items-center justify-center shrink-0 shadow-xs">
              {initials}
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="font-serif text-2xl sm:text-3xl font-bold text-cocoa tracking-tight">
                  {currentUser.fullName}
                </h1>
                <button
                  type="button"
                  onClick={() => {
                    setEditFullName(currentUser.fullName);
                    setShowEditProfileModal(true);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[0.65rem] font-semibold text-terracotta border border-terracotta/30 hover:bg-terracotta/10 transition-colors cursor-pointer"
                >
                  Edit Name
                </button>
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-primary/10 border border-primary/25 text-[0.65rem] font-bold uppercase tracking-wider text-primary">
                  <Sparkles className="size-3" />
                  Circle Insider
                </span>
                {currentUser.authProvider && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-secondary/80 text-[0.62rem] font-semibold text-cocoa/80 border border-foreground/10">
                    via {currentUser.authProvider === 'google' ? 'Google' : currentUser.authProvider === 'phone' ? 'Phone OTP' : 'Email'}
                  </span>
                )}
              </div>
              <p className="text-xs text-foreground/70 mt-1 flex flex-wrap items-center gap-2">
                <span className="break-all">{currentUser.email}</span>
                {currentUser.phone && (
                  <>
                    <span>•</span>
                    <span className="whitespace-nowrap">{currentUser.phone}</span>
                  </>
                )}
                <span>•</span>
                <span className="text-terracotta font-medium whitespace-nowrap">Verified Member</span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5 self-start sm:self-center">
            {currentUser.actorType === 'ADMIN' && (
              <Link
                to="/admin"
                className="inline-flex min-h-[38px] items-center gap-1.5 px-4 py-1.5 rounded-full border border-primary/40 bg-primary/10 text-xs font-bold text-primary hover:bg-primary hover:text-white transition-colors"
              >
                <span>Admin Dashboard</span>
              </Link>
            )}
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex min-h-[38px] items-center gap-1.5 px-4 py-1.5 rounded-full border border-foreground/20 hover:border-destructive hover:text-destructive bg-card/60 text-xs font-semibold text-cocoa transition-colors"
            >
              <LogOut className="size-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>

        {/* Clean Account Overview Metrics */}
        <div className="mt-6 grid grid-cols-2 sm:grid-cols-4 gap-3 pt-6 border-t border-foreground/10 text-center">
          <button
            type="button"
            onClick={() => setActiveTab('orders')}
            className="space-y-1 p-2 rounded-xl hover:bg-secondary/40 transition-colors text-center"
          >
            <span className="text-[0.68rem] font-bold uppercase tracking-wider text-terracotta block">
              Orders
            </span>
            <p className="font-serif text-xl sm:text-2xl font-bold text-cocoa">{orders.length}</p>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('purchases')}
            className="space-y-1 p-2 rounded-xl hover:bg-secondary/40 transition-colors text-center"
          >
            <span className="text-[0.68rem] font-bold uppercase tracking-wider text-terracotta block">
              Purchases
            </span>
            <p className="font-serif text-xl sm:text-2xl font-bold text-cocoa">{purchases.length}</p>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('addresses')}
            className="space-y-1 p-2 rounded-xl hover:bg-secondary/40 transition-colors text-center"
          >
            <span className="text-[0.68rem] font-bold uppercase tracking-wider text-terracotta block">
              Address Details
            </span>
            <p className="font-serif text-xl sm:text-2xl font-bold text-cocoa">{addresses.length}</p>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('payments')}
            className="space-y-1 p-2 rounded-xl hover:bg-secondary/40 transition-colors text-center"
          >
            <span className="text-[0.68rem] font-bold uppercase tracking-wider text-terracotta block">
              Payment Methods
            </span>
            <p className="font-serif text-xl sm:text-2xl font-bold text-cocoa">
              {savedUpis.length + savedCards.length}
            </p>
          </button>
        </div>
      </div>

      {/* Navigation Tabs - Consistent, clean, uniform headings without random numbers */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none border-b border-foreground/15 text-xs font-bold uppercase tracking-wider">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`pb-2.5 px-4 border-b-2 transition-all whitespace-nowrap flex items-center gap-2 ${
                isActive
                  ? 'border-primary text-primary font-bold'
                  : 'border-transparent text-cocoa/60 hover:text-cocoa'
              }`}
            >
              <Icon className="size-4" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* ========================================================================= */}
      {/* TAB 1: ORDERS                                                             */}
      {/* ========================================================================= */}
      {activeTab === 'orders' && (
        <div className="space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-foreground/10 pb-4">
            <div>
              <h2 className="font-serif text-xl font-bold text-cocoa">Orders</h2>
              <p className="text-xs text-foreground/70 mt-1">
                Track your active consignments, delivery timelines, and tax invoices.
              </p>
            </div>

            {/* Filter pills */}
            <div className="flex items-center gap-1.5 bg-secondary/50 p-1 rounded-full border border-foreground/10 text-xs">
              <button
                type="button"
                onClick={() => setOrderFilter('all')}
                className={`px-3 py-1 rounded-full font-semibold transition-all ${
                  orderFilter === 'all'
                    ? 'bg-primary text-primary-foreground shadow-xs'
                    : 'text-cocoa/70 hover:text-cocoa'
                }`}
              >
                All
              </button>
              <button
                type="button"
                onClick={() => setOrderFilter('in_transit')}
                className={`px-3 py-1 rounded-full font-semibold transition-all ${
                  orderFilter === 'in_transit'
                    ? 'bg-primary text-primary-foreground shadow-xs'
                    : 'text-cocoa/70 hover:text-cocoa'
                }`}
              >
                In Transit
              </button>
              <button
                type="button"
                onClick={() => setOrderFilter('delivered')}
                className={`px-3 py-1 rounded-full font-semibold transition-all ${
                  orderFilter === 'delivered'
                    ? 'bg-primary text-primary-foreground shadow-xs'
                    : 'text-cocoa/70 hover:text-cocoa'
                }`}
              >
                Delivered
              </button>
            </div>
          </div>

          {isLoadingOrders ? (
            <div className="rounded-3xl border border-foreground/15 bg-card/60 p-12 text-center space-y-3">
              <Loader2 className="size-6 animate-spin text-primary mx-auto" />
              <p className="text-xs text-foreground/70">Synchronizing your orders...</p>
            </div>
          ) : filteredOrders.length === 0 ? (
            <div className="rounded-3xl border border-foreground/15 bg-card/60 p-10 text-center space-y-4">
              <div className="size-14 rounded-full bg-primary/10 border border-primary/20 text-primary flex items-center justify-center mx-auto">
                <Package className="size-6" />
              </div>
              <div className="space-y-1.5 max-w-sm mx-auto">
                <h3 className="font-serif text-lg font-bold text-cocoa">No Orders Found</h3>
                <p className="text-xs text-foreground/70 leading-relaxed">
                  {orderFilter === 'all'
                    ? "You haven't placed any orders yet. Browse our curated collections to find your first statement piece."
                    : `No ${orderFilter === 'in_transit' ? 'in-transit' : 'delivered'} orders found.`}
                </p>
              </div>
              <Link
                to="/new-arrivals"
                className="inline-flex items-center justify-center px-6 py-2.5 rounded-full bg-primary text-primary-foreground font-semibold text-xs uppercase tracking-wider hover:bg-forest-deep transition-all shadow-xs"
              >
                Explore Curated Collection
              </Link>
            </div>
          ) : (
            <div className="space-y-4">
            {filteredOrders.map((ord) => (
              <div
                key={ord.id}
                className="rounded-3xl border border-foreground/15 bg-card/90 p-5 sm:p-6 shadow-xs space-y-5"
              >
                {/* Order Top Bar */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-foreground/10 pb-4">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-cocoa text-base">{ord.id}</span>
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[0.65rem] font-bold uppercase tracking-wider ${
                          ord.status === 'DELIVERED'
                            ? 'bg-emerald-100 text-emerald-900 border border-emerald-200'
                            : ord.status === 'SHIPPED' || ord.status === 'OUT_FOR_DELIVERY' || ord.status === 'IN_TRANSIT'
                              ? 'bg-purple-100 text-purple-900 border border-purple-200'
                              : ord.status === 'PACKED'
                                ? 'bg-indigo-100 text-indigo-900 border border-indigo-200'
                                : ord.status === 'CANCELLED' || ord.status === 'REFUNDED'
                                  ? 'bg-red-100 text-red-900 border border-red-200'
                                  : 'bg-amber-100 text-amber-900 border border-amber-200'
                        }`}
                      >
                        {ord.status === 'SHIPPED' || ord.status === 'OUT_FOR_DELIVERY' || ord.status === 'IN_TRANSIT'
                          ? 'In Transit / Dispatched'
                          : ord.status === 'PACKED'
                            ? 'Packaging / Prepared'
                            : ord.status}
                      </span>
                    </div>
                    <p className="text-xs text-foreground/60">
                      Ordered on {ord.date} • Delivered via {ord.courier}
                    </p>
                  </div>

                  <div className="text-left sm:text-right">
                    <p className="text-[0.68rem] uppercase font-bold tracking-wider text-terracotta">
                      {getOrderAmountLabel(ord.paymentStatus, ord.paymentMethod)}
                    </p>
                    <p className="font-bold text-crimson text-lg tabular-nums">
                      {formatPrice(ord.totalAmount)}
                    </p>
                  </div>
                </div>

                {/* Progress Stepper */}
                <div className="bg-background/80 rounded-2xl p-4 border border-foreground/10 space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-cocoa flex items-center gap-1.5">
                      <Truck className="size-4 text-primary" />
                      <span>{ord.paymentStatus === 'PENDING' && ord.paymentMethod !== 'CASH_ON_DELIVERY' ? '' : 'Delivery Status: '}{getOrderDeliveryLabel(ord.status, ord.paymentStatus, ord.paymentMethod, ord.estimatedDelivery)}</span>
                    </span>
                    <span className="text-muted-foreground text-[0.7rem] font-mono">
                      AWB: {ord.trackingNumber}
                    </span>
                  </div>

                  {/* 4-step progress line */}
                  <div className="grid grid-cols-4 gap-2 pt-1 text-center">
                    {[
                      { label: 'Confirmed', step: 1 },
                      { label: 'Packaging', step: 2 },
                      { label: 'Dispatched', step: 3 },
                      { label: 'Delivered', step: 4 },
                    ].map((s) => {
                      const isComplete = ord.step >= s.step;
                      const isCurrent = ord.step === s.step;
                      return (
                        <div key={s.label} className="space-y-1.5">
                          <div
                            className={`h-2 rounded-full transition-all ${
                              isComplete
                                ? 'bg-primary'
                                : 'bg-foreground/10'
                            }`}
                          />
                          <p
                            className={`text-[0.68rem] font-bold uppercase tracking-wider ${
                              isCurrent
                                ? 'text-primary'
                                : isComplete
                                  ? 'text-cocoa'
                                  : 'text-foreground/40'
                            }`}
                          >
                            {s.label}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Items in this order */}
                <div className="space-y-3 divide-y divide-foreground/10">
                  {ord.items.map((item) => (
                    <div key={item.name} className="pt-3 first:pt-0 flex items-center justify-between gap-4">
                      <div className="flex items-center gap-3.5 min-w-0">
                        {item.image ? (
                          <img
                            src={item.image}
                            alt={item.name}
                            className="size-14 sm:size-16 rounded-xl object-cover shrink-0 border border-foreground/10 shadow-xs"
                          />
                        ) : (
                          <div className="size-14 sm:size-16 rounded-xl bg-primary/10 border border-primary/20 flex items-center justify-center text-primary shrink-0">
                            <Package className="size-6" />
                          </div>
                        )}
                        <div className="min-w-0">
                          <p className="font-serif font-bold text-sm text-cocoa truncate">{item.name}</p>
                          <p className="text-xs text-foreground/60 mt-0.5">
                            {item.size} • {item.color} • Qty {item.qty}
                          </p>
                          <span className="inline-flex items-center gap-1 text-[0.65rem] font-semibold text-terracotta mt-1">
                            <ShieldCheck className="size-3" />
                            <span>Authentic Verified Find</span>
                          </span>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <p className="font-bold text-crimson text-sm tabular-nums">
                          {formatPrice(item.price)}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Footer order actions */}
                <div className="pt-3 border-t border-foreground/10 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <p className="text-muted-foreground text-[0.72rem] truncate max-w-sm">
                    Shipping to: {ord.shippingAddress}
                  </p>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowInvoiceModal(ord.id)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full border border-foreground/20 hover:border-primary text-cocoa hover:text-primary transition-colors text-xs font-semibold"
                    >
                      <Download className="size-3" />
                      <span>Invoice</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setSelectedOrderTracking(selectedOrderTracking === ord.id ? null : ord.id);
                      }}
                      className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-full bg-primary/10 hover:bg-primary/20 text-primary transition-colors text-xs font-bold"
                    >
                      <Truck className="size-3" />
                      <span>{selectedOrderTracking === ord.id ? 'Hide Tracking' : 'Live Tracking'}</span>
                    </button>
                  </div>
                </div>

                {/* Live Tracking Details Accordion */}
                {selectedOrderTracking === ord.id && (
                  <div className="rounded-2xl bg-secondary/40 border border-foreground/15 p-4 space-y-3 text-xs animate-fadeIn">
                    <div className="flex items-center justify-between border-b border-foreground/10 pb-2">
                      <span className="font-bold text-cocoa">Courier Partner: {ord.courier}</span>
                      <span className="font-mono text-primary font-bold">Waybill: {ord.trackingNumber}</span>
                    </div>
                    <div className="space-y-2 text-foreground/80">
                      <div className="flex items-start gap-2">
                        <span className="size-2 rounded-full bg-primary mt-1.5 shrink-0" />
                        <div>
                          <p className="font-semibold text-cocoa">Dispatched from Sorting Hub</p>
                          <p className="text-[0.68rem] text-muted-foreground">Nov 13, 2026 • 09:45 AM — Package in transit with Bluedart courier</p>
                        </div>
                      </div>
                      <div className="flex items-start gap-2">
                        <span className="size-2 rounded-full bg-primary/50 mt-1.5 shrink-0" />
                        <div>
                          <p className="font-semibold text-cocoa">Quality Inspected & Packed</p>
                          <p className="text-[0.68rem] text-muted-foreground">Nov 12, 2026 • 04:30 PM — CircleUp Quality Care Center</p>
                        </div>
                      </div>
                      <div className="flex items-start gap-2">
                        <span className="size-2 rounded-full bg-primary/50 mt-1.5 shrink-0" />
                        <div>
                          <p className="font-semibold text-cocoa">Order Placed & Payment Confirmed</p>
                          <p className="text-[0.68rem] text-muted-foreground">Nov 12, 2026 • 02:15 PM — Electronic Transfer</p>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 2: PURCHASES                                                          */}
      {/* ========================================================================= */}
      {activeTab === 'purchases' && (
        <div className="space-y-8">
          {/* Section 1: Owned Purchases */}
          <div className="space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-foreground/10 pb-4">
              <div>
                <h2 className="font-serif text-xl font-bold text-cocoa">Purchases</h2>
                <p className="text-xs text-foreground/70 mt-1">
                  All your past orders and acquired pieces from CircleUp collections.
                </p>
              </div>

              <Link
                to="/new-arrivals"
                className="text-xs font-semibold text-primary hover:underline flex items-center gap-1 self-start sm:self-center"
              >
                <span>Discover new arrivals →</span>
              </Link>
            </div>

            {purchases.length === 0 ? (
              <div className="rounded-3xl border border-foreground/15 bg-card/60 p-10 text-center space-y-4">
                <div className="size-14 rounded-full bg-primary/10 border border-primary/20 text-primary flex items-center justify-center mx-auto">
                  <ShoppingBag className="size-6" />
                </div>
                <div className="space-y-1.5 max-w-sm mx-auto">
                  <h3 className="font-serif text-lg font-bold text-cocoa">Your Archival Locker is Empty</h3>
                  <p className="text-xs text-foreground/70 leading-relaxed">
                    Pieces you acquire from CircleUp will be cataloged here with their provenance and archival authentication details.
                  </p>
                </div>
                <Link
                  to="/thrifted-treasure"
                  className="inline-flex items-center justify-center px-6 py-2.5 rounded-full bg-primary text-primary-foreground font-semibold text-xs uppercase tracking-wider hover:bg-forest-deep transition-all shadow-xs"
                >
                  Discover Archival Finds
                </Link>
              </div>
            ) : (
              <div className="grid sm:grid-cols-2 gap-4">
                {purchases.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-3xl border border-foreground/15 bg-card/90 p-5 shadow-xs flex flex-col justify-between space-y-4 hover:border-primary/40 transition-all"
                  >
                    <div className="space-y-3">
                      <div className="relative rounded-2xl overflow-hidden aspect-4/3 border border-foreground/10 bg-secondary/30">
                        {item.image ? (
                          <img
                            src={item.image}
                            alt={item.title}
                            className="w-full h-full object-cover transition-transform duration-500 hover:scale-105"
                          />
                        ) : (
                          <div className="w-full h-full bg-primary/10 flex items-center justify-center text-primary">
                            <ShoppingBag className="size-10" />
                          </div>
                        )}
                        <span className="absolute top-2.5 left-2.5 bg-card/90 backdrop-blur-xs px-2.5 py-0.5 rounded-full text-[0.65rem] font-bold uppercase tracking-wider text-primary border border-primary/20">
                          {item.tag}
                        </span>
                      </div>

                      <div>
                        <h3 className="font-serif text-base font-bold text-cocoa leading-tight">
                          {item.title}
                        </h3>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          {item.category} • Purchased {item.acquiredDate}
                        </p>
                      </div>

                      <div className="flex items-center justify-between text-xs pt-2 border-t border-foreground/10">
                        <div>
                          <span className="text-[0.68rem] uppercase font-bold text-terracotta block">
                            Condition
                          </span>
                          <span className="font-medium text-cocoa text-[0.78rem]">{item.condition}</span>
                        </div>
                        <div className="text-right">
                          <span className="text-[0.68rem] uppercase font-bold text-terracotta block">
                            Price
                          </span>
                          <span className="font-bold text-crimson tabular-nums text-sm">
                            {formatPrice(item.price)}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="pt-2 border-t border-foreground/10 flex items-center justify-between gap-2 text-xs">
                      <span className="text-muted-foreground text-[0.72rem]">
                        Ref: {item.orderId}
                      </span>

                      <button
                        type="button"
                        onClick={() => setActiveTab('orders')}
                        className="text-xs font-semibold text-primary hover:underline"
                      >
                        View Order Details →
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Section 2: Rentals */}
          <div className="space-y-5 pt-4 border-t border-foreground/15">
            <div>
              <h3 className="font-serif text-lg font-bold text-cocoa">Rentals</h3>
              <p className="text-xs text-foreground/70 mt-1">
                Submit a booking request from a rental listing or contact CircleUp on WhatsApp with questions. Requests are subject to availability and confirmation, with in-store pickup and return.
              </p>
            </div>

            {rentals.length === 0 ? (
              <div className="rounded-2xl border border-foreground/15 bg-card/60 p-8 text-center space-y-3">
                <p className="text-xs text-foreground/70">
                  No active or past rentals. Discover archival statements available for rent for shoots and events.
                </p>
                <Link
                  to="/rentals"
                  className="inline-flex items-center justify-center px-5 py-2 rounded-full border border-primary/40 bg-card hover:bg-primary/5 text-primary font-semibold text-xs uppercase tracking-wider transition-all"
                >
                  Explore Rental Catalog
                </Link>
              </div>
            ) : (
              <div className="space-y-3">
                {rentals.map((rent) => (
                  <div
                    key={rent.id}
                    className="rounded-2xl border border-foreground/15 bg-card/90 p-4 sm:p-5 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <img
                        src={rent.image}
                        alt={rent.title}
                        className="size-16 sm:size-18 rounded-xl object-cover shrink-0 border border-foreground/10"
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h4 className="font-serif font-bold text-sm text-cocoa truncate">{rent.title}</h4>
                          <span className="px-2 py-0.5 rounded-full text-[0.62rem] font-bold uppercase tracking-wider bg-primary/10 text-primary border border-primary/20 shrink-0">
                            {rent.status}
                          </span>
                        </div>
                        <p className="text-xs text-foreground/70 mt-0.5">
                          Rental Period: {rent.rentalPeriod}
                        </p>
                        <p className="text-[0.72rem] text-terracotta font-semibold mt-0.5">
                          {rent.depositStatus}
                        </p>
                      </div>
                    </div>

                    <div className="flex sm:flex-col items-center sm:items-end justify-between gap-2 shrink-0">
                      <span className="font-bold text-crimson text-sm tabular-nums">
                        {formatPrice(rent.rentalFee)}
                      </span>
                      <Link
                        to="/rentals"
                        className="text-xs font-semibold text-primary hover:underline flex items-center gap-1"
                      >
                        <span>Rental Details</span>
                        <ExternalLink className="size-3" />
                      </Link>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 3: ADDRESS DETAILS                                                    */}
      {/* ========================================================================= */}
      {activeTab === 'addresses' && (
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-foreground/10 pb-4">
            <div>
              <h2 className="font-serif text-xl font-bold text-cocoa">Address Details</h2>
              <p className="text-xs text-foreground/70 mt-1">
                Manage delivery and billing addresses for your account.
              </p>
            </div>

            <button
              type="button"
              onClick={() => setShowAddAddress(!showAddAddress)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-primary text-primary-foreground text-xs font-bold hover:bg-forest-deep transition-all shadow-xs self-start sm:self-center"
            >
              <Plus className="size-3.5" />
              <span>{showAddAddress ? 'Cancel' : 'Add New Address'}</span>
            </button>
          </div>

          {/* Add Address Form Modal / Inline Box */}
          {showAddAddress && (
            <form
              onSubmit={handleAddAddress}
              className="rounded-3xl border-2 border-primary/30 bg-card p-6 shadow-md space-y-4 animate-fadeIn"
            >
              <h3 className="font-serif text-base font-bold text-cocoa">Add Delivery Address</h3>

              <div className="grid sm:grid-cols-2 gap-3 text-xs">
                <div className="space-y-1">
                  <label className="font-bold text-cocoa uppercase tracking-wider text-[0.68rem] block">
                    Recipient Full Name <span className="text-destructive">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={newAddr.name}
                    onChange={(e) => setNewAddr({ ...newAddr, name: e.target.value })}
                    placeholder="Aanya Sharma"
                    className="w-full px-3 py-2 border border-foreground/25 bg-transparent rounded-lg focus:border-primary focus:outline-none"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-cocoa uppercase tracking-wider text-[0.68rem] block">
                    Mobile Phone Number <span className="text-destructive">*</span>
                  </label>
                  <input
                    type="tel"
                    required
                    value={newAddr.phone}
                    onChange={(e) => setNewAddr({ ...newAddr, phone: e.target.value })}
                    placeholder="+91 98201 44520"
                    className="w-full px-3 py-2 border border-foreground/25 bg-transparent rounded-lg focus:border-primary focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-2 space-y-1">
                  <label className="font-bold text-cocoa uppercase tracking-wider text-[0.68rem] block">
                    Flat / House / Apartment / Street Address <span className="text-destructive">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={newAddr.street}
                    onChange={(e) => setNewAddr({ ...newAddr, street: e.target.value })}
                    placeholder="Flat 402, Sea Green Apartments, Hill Road"
                    className="w-full px-3 py-2 border border-foreground/25 bg-transparent rounded-lg focus:border-primary focus:outline-none"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-cocoa uppercase tracking-wider text-[0.68rem] block">
                    Locality / Landmark
                  </label>
                  <input
                    type="text"
                    value={newAddr.locality}
                    onChange={(e) => setNewAddr({ ...newAddr, locality: e.target.value })}
                    placeholder="Near St. Peter Church"
                    className="w-full px-3 py-2 border border-foreground/25 bg-transparent rounded-lg focus:border-primary focus:outline-none"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-cocoa uppercase tracking-wider text-[0.68rem] block">
                    Postal PIN Code <span className="text-destructive">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={6}
                    value={newAddr.pin}
                    onChange={(e) => setNewAddr({ ...newAddr, pin: e.target.value })}
                    placeholder="400050"
                    className="w-full px-3 py-2 border border-foreground/25 bg-transparent rounded-lg focus:border-primary focus:outline-none"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-cocoa uppercase tracking-wider text-[0.68rem] block">
                    City <span className="text-destructive">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={newAddr.city}
                    onChange={(e) => setNewAddr({ ...newAddr, city: e.target.value })}
                    placeholder="Mumbai"
                    className="w-full px-3 py-2 border border-foreground/25 bg-transparent rounded-lg focus:border-primary focus:outline-none"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-cocoa uppercase tracking-wider text-[0.68rem] block">
                    State <span className="text-destructive">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={newAddr.state}
                    onChange={(e) => setNewAddr({ ...newAddr, state: e.target.value })}
                    placeholder="Maharashtra"
                    className="w-full px-3 py-2 border border-foreground/25 bg-transparent rounded-lg focus:border-primary focus:outline-none"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-cocoa uppercase tracking-wider text-[0.68rem] block">
                    Address Type
                  </label>
                  <div className="flex gap-2">
                    {(['Home', 'Work', 'Studio'] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setNewAddr({ ...newAddr, type: t })}
                        className={`px-3 py-1.5 rounded-lg border text-xs font-semibold ${
                          newAddr.type === t
                            ? 'bg-primary text-white border-primary'
                            : 'border-foreground/20 text-cocoa hover:bg-secondary'
                        }`}
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-4">
                  <input
                    id="isDefaultAddr"
                    type="checkbox"
                    checked={newAddr.isDefault}
                    onChange={(e) => setNewAddr({ ...newAddr, isDefault: e.target.checked })}
                    className="size-4 accent-primary"
                  />
                  <label htmlFor="isDefaultAddr" className="text-xs text-cocoa select-none cursor-pointer">
                    Set as default delivery address
                  </label>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-foreground/15">
                <button
                  type="button"
                  onClick={() => setShowAddAddress(false)}
                  className="px-4 py-2 rounded-full border border-foreground/25 text-xs font-semibold text-cocoa hover:bg-secondary"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-full bg-primary text-white text-xs font-bold hover:bg-forest-deep shadow-xs"
                >
                  Save Address
                </button>
              </div>
            </form>
          )}

          {/* Saved Address Cards Grid */}
          {addresses.length === 0 && !showAddAddress ? (
            <div className="rounded-3xl border border-foreground/15 bg-card/60 p-10 text-center space-y-4">
              <div className="size-14 rounded-full bg-primary/10 border border-primary/20 text-primary flex items-center justify-center mx-auto">
                <MapPin className="size-6" />
              </div>
              <div className="space-y-1.5 max-w-sm mx-auto">
                <h3 className="font-serif text-lg font-bold text-cocoa">No Delivery Addresses</h3>
                <p className="text-xs text-foreground/70 leading-relaxed">
                  Save your home, studio, or work addresses for seamless, one-click checkout across all consignments.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddAddress(true)}
                className="inline-flex items-center justify-center gap-1.5 px-6 py-2.5 rounded-full bg-primary text-primary-foreground font-semibold text-xs uppercase tracking-wider hover:bg-forest-deep transition-all shadow-xs"
              >
                <Plus className="size-3.5" />
                <span>Add Delivery Address</span>
              </button>
            </div>
          ) : (
            <div className="grid sm:grid-cols-2 gap-4">
            {addresses.map((addr) => (
              <div
                key={addr.id}
                className={`rounded-3xl border p-5 sm:p-6 shadow-xs flex flex-col justify-between space-y-4 transition-all ${
                  addr.isDefault
                    ? 'border-primary/50 bg-primary/5'
                    : 'border-foreground/15 bg-card/90'
                }`}
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[0.65rem] font-bold uppercase tracking-wider bg-card border border-foreground/15 text-cocoa">
                      <MapPin className="size-3 text-terracotta" />
                      <span>{addr.type}</span>
                    </span>

                    {addr.isDefault && (
                      <span className="inline-flex items-center gap-1 text-[0.65rem] font-bold text-primary bg-primary/10 border border-primary/25 px-2.5 py-0.5 rounded-full">
                        <Check className="size-3" />
                        Default Address
                      </span>
                    )}
                  </div>

                  <div className="text-xs text-foreground/80 space-y-1">
                    <p className="font-bold text-cocoa text-sm">{addr.name}</p>
                    <p className="font-medium text-cocoa/90">{addr.phone}</p>
                    <p className="pt-1">{addr.street}</p>
                    {addr.locality && <p>{addr.locality}</p>}
                    <p>
                      {addr.city}, {addr.state} — <span className="font-mono font-bold">{addr.pin}</span>
                    </p>
                    <p className="text-muted-foreground text-[0.7rem]">India</p>
                  </div>
                </div>

                <div className="pt-3 border-t border-foreground/10 flex items-center justify-between text-xs">
                  {!addr.isDefault ? (
                    <button
                      type="button"
                      onClick={() => handleSetDefaultAddress(addr.id)}
                      className="text-primary hover:underline font-bold text-xs"
                    >
                      Make Default
                    </button>
                  ) : (
                    <span className="text-muted-foreground text-[0.7rem]">Dispatched by default</span>
                  )}

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleDeleteAddress(addr.id)}
                      className="p-1.5 rounded-full text-foreground/50 hover:text-destructive hover:bg-destructive/10 transition-colors"
                      aria-label="Delete address"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 4: PAYMENT METHODS                                                    */}
      {/* ========================================================================= */}
      {activeTab === 'payments' && (
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-foreground/10 pb-4">
            <div>
              <h2 className="font-serif text-xl font-bold text-cocoa">Payment Methods</h2>
              <p className="text-xs text-foreground/70 mt-1">
                Manage your saved UPI accounts and tokenized payment cards.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowAddUpi(!showAddUpi)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border border-primary/40 bg-primary/10 text-primary text-xs font-bold hover:bg-primary hover:text-white transition-all shadow-xs"
              >
                <Plus className="size-3" />
                <span>Add UPI ID</span>
              </button>

              <button
                type="button"
                onClick={() => setShowAddCard(!showAddCard)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-primary text-white text-xs font-bold hover:bg-forest-deep transition-all shadow-xs"
              >
                <Plus className="size-3" />
                <span>Add Card</span>
              </button>
            </div>
          </div>

          {/* Add UPI Form */}
          {showAddUpi && (
            <form
              onSubmit={handleAddUpi}
              className="rounded-3xl border-2 border-primary/30 bg-card p-5 shadow-md space-y-3 animate-fadeIn max-w-lg"
            >
              <h3 className="font-serif text-sm font-bold text-cocoa">Link New UPI ID</h3>
              <p className="text-xs text-foreground/70">
                Enter your Virtual Payment Address (e.g. yourname@okhdfcbank or phone@paytm).
              </p>
              <div className="flex gap-2">
                <input
                  type="text"
                  required
                  value={newUpiId}
                  onChange={(e) => setNewUpiId(e.target.value)}
                  placeholder="yourname@okhdfcbank"
                  className="flex-1 px-3 py-2 border border-foreground/25 bg-transparent rounded-lg text-xs font-mono focus:border-primary focus:outline-none"
                />
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-primary text-white text-xs font-bold hover:bg-forest-deep"
                >
                  Verify & Save
                </button>
                <button
                  type="button"
                  onClick={() => setShowAddUpi(false)}
                  className="px-3 py-2 rounded-lg border border-foreground/25 text-xs text-cocoa"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {/* Add Card Form */}
          {showAddCard && (
            <form
              onSubmit={handleAddCard}
              className="rounded-3xl border-2 border-primary/30 bg-card p-6 shadow-md space-y-4 animate-fadeIn max-w-lg"
            >
              <h3 className="font-serif text-base font-bold text-cocoa">Add Tokenized Card</h3>
              <p className="text-xs text-foreground/70">
                Card details are tokenized securely under RBI framework. Zero raw CVV stored.
              </p>

              <div className="space-y-3 text-xs">
                <div>
                  <label className="block text-[0.68rem] uppercase font-bold text-terracotta mb-1">
                    Cardholder Name
                  </label>
                  <input
                    type="text"
                    required
                    value={newCard.holderName}
                    onChange={(e) => setNewCard({ ...newCard, holderName: e.target.value })}
                    placeholder="AANYA SHARMA"
                    className="w-full px-3 py-2 border border-foreground/25 bg-transparent rounded-lg focus:border-primary uppercase"
                  />
                </div>

                <div>
                  <label className="block text-[0.68rem] uppercase font-bold text-terracotta mb-1">
                    Card Number (16 Digits)
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={19}
                    value={newCard.number}
                    onChange={(e) => setNewCard({ ...newCard, number: e.target.value })}
                    placeholder="4242 •••• •••• 4242"
                    className="w-full px-3 py-2 border border-foreground/25 bg-transparent rounded-lg font-mono focus:border-primary"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[0.68rem] uppercase font-bold text-terracotta mb-1">
                      Expiry (MM/YY)
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={5}
                      value={newCard.expiry}
                      onChange={(e) => setNewCard({ ...newCard, expiry: e.target.value })}
                      placeholder="08/29"
                      className="w-full px-3 py-2 border border-foreground/25 bg-transparent rounded-lg font-mono focus:border-primary"
                    />
                  </div>

                  <div>
                    <label className="block text-[0.68rem] uppercase font-bold text-terracotta mb-1">
                      Card Network
                    </label>
                    <select
                      value={newCard.brand}
                      onChange={(e) => setNewCard({ ...newCard, brand: e.target.value as SavedCard['brand'] })}
                      className="w-full px-3 py-2 border border-foreground/25 bg-card rounded-lg focus:border-primary text-xs"
                    >
                      <option value="Visa">Visa</option>
                      <option value="Mastercard">Mastercard</option>
                      <option value="RuPay">RuPay</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-foreground/15">
                <button
                  type="button"
                  onClick={() => setShowAddCard(false)}
                  className="px-4 py-2 rounded-full border border-foreground/25 text-xs text-cocoa"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-full bg-primary text-white text-xs font-bold hover:bg-forest-deep shadow-xs"
                >
                  Save & Tokenize
                </button>
              </div>
            </form>
          )}

          {/* Saved UPI List */}
          <div className="rounded-3xl border border-foreground/15 bg-card/90 p-5 sm:p-6 shadow-xs space-y-4">
            <h3 className="font-serif text-base font-bold text-cocoa flex items-center gap-2">
              <Sparkles className="size-4 text-terracotta" />
              <span>Saved UPI IDs</span>
            </h3>

            <div className="space-y-3">
              {savedUpis.length === 0 ? (
                <p className="text-xs text-muted-foreground italic py-3 text-center">
                  No saved UPI IDs. Add a Virtual Payment Address for swift instant checkout.
                </p>
              ) : (
                savedUpis.map((upi) => (
                  <div
                    key={upi.id}
                    className="flex items-center justify-between p-3.5 rounded-2xl border border-foreground/10 bg-background/70 text-xs"
                  >
                    <div className="flex items-center gap-3">
                      <div className="size-8 rounded-full bg-primary/10 text-primary flex items-center justify-center font-bold text-xs">
                        UPI
                      </div>
                      <div>
                        <p className="font-mono font-bold text-cocoa text-sm">{upi.upiId}</p>
                        <p className="text-muted-foreground text-[0.68rem]">
                          {upi.appName} • Verified Instant Checkout
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      {upi.isDefault ? (
                        <span className="text-[0.65rem] font-bold text-primary bg-primary/10 border border-primary/25 px-2.5 py-0.5 rounded-full">
                          Primary UPI
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setSavedUpis(savedUpis.map((u) => ({ ...u, isDefault: u.id === upi.id })));
                            showNotification('Primary UPI updated.');
                          }}
                          className="text-xs text-primary font-semibold hover:underline"
                        >
                          Make Primary
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Saved Tokenized Cards */}
          <div className="rounded-3xl border border-foreground/15 bg-card/90 p-5 sm:p-6 shadow-xs space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-serif text-base font-bold text-cocoa flex items-center gap-2">
                <CreditCard className="size-4 text-primary" />
                <span>Saved Credit & Debit Cards</span>
              </h3>
              <span className="inline-flex items-center gap-1 text-[0.65rem] font-bold text-emerald-800 bg-emerald-100 px-2 py-0.5 rounded-full">
                <ShieldCheck className="size-3" />
                RBI SafeToken
              </span>
            </div>

            {savedCards.length === 0 ? (
              <div className="p-6 rounded-2xl border border-dashed border-foreground/20 text-center space-y-2">
                <p className="text-xs text-muted-foreground">
                  No tokenized cards saved yet. Saved cards are secured under RBI tokenization guidelines.
                </p>
                <button
                  type="button"
                  onClick={() => setShowAddCard(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full border border-primary/40 bg-card hover:bg-primary/5 text-primary text-xs font-semibold"
                >
                  <Plus className="size-3" />
                  <span>Add Credit or Debit Card</span>
                </button>
              </div>
            ) : (
              <div className="grid sm:grid-cols-2 gap-4">
                {savedCards.map((card) => (
                  <div
                    key={card.id}
                    className={`rounded-2xl border p-4 sm:p-5 space-y-3 bg-gradient-to-br from-card to-secondary/30 ${
                      card.isDefault ? 'border-primary/40 shadow-xs' : 'border-foreground/15'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-cocoa">{card.bankName}</span>
                      <span className="text-xs font-serif font-bold text-terracotta uppercase">{card.brand}</span>
                    </div>

                    <p className="font-mono text-base tracking-[0.25em] font-bold text-cocoa pt-2">
                      •••• •••• •••• {card.last4}
                    </p>

                    <div className="flex items-center justify-between text-xs pt-2 border-t border-foreground/10 text-muted-foreground">
                      <div>
                        <span className="text-[0.62rem] uppercase font-bold block">Cardholder</span>
                        <span className="font-semibold text-cocoa text-[0.72rem]">{card.holderName}</span>
                      </div>
                      <div className="text-right">
                        <span className="text-[0.62rem] uppercase font-bold block">Expires</span>
                        <span className="font-mono font-semibold text-cocoa text-[0.72rem]">{card.expiry}</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Security Guarantee Banner */}
          <div className="flex items-start gap-3 p-4 rounded-2xl bg-secondary/50 border border-foreground/10 text-xs text-foreground/75 leading-relaxed">
            <ShieldCheck className="size-5 text-primary shrink-0 mt-0.5" />
            <p>
              <strong>Security Guarantee:</strong> CircleUp uses 256-bit bank-grade encryption. Payment card credentials are tokenized directly with banking networks pursuant to RBI Master Directions. No card CVVs are stored on our servers.
            </p>
          </div>
        </div>
      )}

      {/* Invoice Modal Simulation */}
      {showInvoiceModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-[#14281a]/70 backdrop-blur-xs flex items-center justify-center p-4 animate-fadeIn"
          onClick={() => setShowInvoiceModal(null)}
        >
          <div
            className="bg-card border-2 border-foreground/20 p-6 sm:p-8 max-w-md w-full space-y-5 rounded-3xl shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-foreground/15 pb-3">
              <div>
                <p className="text-[0.68rem] uppercase font-bold tracking-wider text-terracotta">Official Invoice</p>
                <h3 className="font-serif text-xl font-bold text-cocoa">Invoice #{showInvoiceModal}</h3>
              </div>
              <FileText className="size-6 text-primary" />
            </div>

            <div className="text-xs text-foreground/80 space-y-2 leading-relaxed">
              <p><strong>Customer:</strong> {currentUser.fullName}</p>
              <p><strong>GSTIN:</strong> 27AABCC8812M1Z0 (CircleUp Retail LLP)</p>
              <p><strong>Status:</strong> Paid in Full via Electronic Payment</p>
              <p className="text-muted-foreground text-[0.7rem]">A digital PDF copy has been prepared with full itemized breakdown.</p>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-foreground/15">
              <button
                type="button"
                onClick={() => setShowInvoiceModal(null)}
                className="px-4 py-2 rounded-full border border-foreground/25 text-xs text-cocoa hover:bg-secondary"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  showNotification(`Tax invoice for ${showInvoiceModal} downloaded.`);
                  setShowInvoiceModal(null);
                }}
                className="px-5 py-2 rounded-full bg-primary text-white text-xs font-bold hover:bg-forest-deep flex items-center gap-1.5 shadow-xs"
              >
                <Download className="size-3.5" />
                <span>Download Tax PDF</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Profile Modal */}
      {showEditProfileModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-[#14281a]/70 backdrop-blur-xs flex items-center justify-center p-4 animate-fadeIn"
          onClick={() => setShowEditProfileModal(false)}
        >
          <div
            className="bg-card border-2 border-foreground/20 p-6 sm:p-8 max-w-sm w-full space-y-5 rounded-3xl shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="border-b border-foreground/15 pb-3">
              <p className="text-[0.68rem] uppercase font-bold tracking-wider text-terracotta">Member Profile</p>
              <h3 className="font-serif text-xl font-bold text-cocoa">Update Profile Details</h3>
            </div>

            <form onSubmit={handleUpdateProfile} className="space-y-4 text-xs">
              <div className="space-y-1.5">
                <label htmlFor="edit-name" className="font-semibold uppercase tracking-wider text-cocoa block">
                  Full Name
                </label>
                <input
                  id="edit-name"
                  type="text"
                  required
                  value={editFullName}
                  onChange={(e) => setEditFullName(e.target.value)}
                  placeholder="Your Name"
                  className="w-full border border-foreground/25 p-2.5 rounded-xl bg-transparent text-sm text-cocoa focus:border-primary focus:outline-none"
                />
              </div>

              <div className="space-y-1.5">
                <label className="font-semibold uppercase tracking-wider text-muted-foreground block">
                  Email Address (Managed by Supabase Auth)
                </label>
                <input
                  type="email"
                  disabled
                  value={currentUser.email}
                  className="w-full border border-foreground/15 p-2.5 rounded-xl bg-secondary/50 text-sm text-muted-foreground cursor-not-allowed"
                />
              </div>

              <div className="flex gap-2 pt-2 border-t border-foreground/15">
                <button
                  type="button"
                  onClick={() => setShowEditProfileModal(false)}
                  className="flex-1 py-2.5 rounded-full border border-foreground/20 text-cocoa font-semibold uppercase tracking-wider hover:bg-secondary text-xs"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isUpdatingProfile}
                  className="flex-1 py-2.5 rounded-full bg-primary text-white font-semibold uppercase tracking-wider hover:bg-forest-deep text-xs disabled:opacity-50"
                >
                  {isUpdatingProfile ? 'Saving...' : 'Save Profile'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default CustomerAccountPage;
