import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VinylMusicPlayer } from '../src/components/audio/VinylMusicPlayer';

describe('VinylMusicPlayer', () => {
  let host: HTMLDivElement;
  let root: Root;
  let audio: HTMLAudioElement;

  function click(label: string) {
    const button = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    expect(button).not.toBeNull();
    act(() => button.click());
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const playing = new WeakSet<HTMLMediaElement>();
    vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(function (this: HTMLMediaElement) {
      return !playing.has(this);
    });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
      playing.add(this);
      this.dispatchEvent(new Event('playing'));
      return Promise.resolve();
    });
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
      playing.delete(this);
      this.dispatchEvent(new Event('pause'));
    });

    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(<VinylMusicPlayer />));
    audio = host.querySelector('audio')!;
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('does not load or play audio until the user explicitly starts it', () => {
    expect(host.textContent).toContain('33⅓ Vinyl');
    expect(audio.preload).toBe('none');
    expect(audio.hasAttribute('src')).toBe(false);

    act(() => window.dispatchEvent(new MouseEvent('click')));
    expect(audio.hasAttribute('src')).toBe(false);
    expect(audio.paused).toBe(true);

    click('Play background vinyl music (CircleUp Radio)');
    expect(audio.src).toContain('mystic-groove-electric-guitar.mp3');
    expect(audio.paused).toBe(false);
    click('Pause background vinyl music');
    expect(audio.paused).toBe(true);
  });

  it('offers exactly the two Mystic Groove tracks in the expandable turntable', () => {
    click('Open vinyl turntable controls');
    expect(audio.hasAttribute('src')).toBe(false);
    const choices = [...host.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(choices.map((choice) => choice.labels?.[0]?.textContent)).toEqual([
      'Mystic Groove – Electric Guitar Desert Funk',
      'Mystic Groove – Hypnotic Instrumental Desert Funk',
    ]);
    expect(choices[0]?.checked).toBe(true);
    act(() => choices[1]?.click());
    expect(choices[1]?.checked).toBe(true);
    expect(audio.paused).toBe(true);
    expect(audio.hasAttribute('src')).toBe(false);
    click('Play vinyl music');
    expect(audio.src).toContain('mystic-groove-hypnotic.mp3');
    expect(audio.paused).toBe(false);

    click('Next track');
    expect(choices[0]?.checked).toBe(true);
    expect(audio.src).toContain('mystic-groove-electric-guitar.mp3');
    expect(audio.paused).toBe(false);
    click('Minimize vinyl player');
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  });

  it('preserves manual pause and updates the audio volume controls', () => {
    click('Play background vinyl music (CircleUp Radio)');
    click('Pause background vinyl music');
    act(() => window.dispatchEvent(new MouseEvent('click')));
    expect(audio.paused).toBe(true);
    click('Open vinyl turntable controls');
    const volumeSlider = host.querySelector<HTMLInputElement>('input[type="range"]')!;
    act(() => {
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      nativeSetter?.call(volumeSlider, '0.8');
      volumeSlider.dispatchEvent(new Event('input', { bubbles: true }));
      volumeSlider.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(audio.volume).toBe(0.8);
    click('Mute');
    expect(audio.volume).toBe(0);
    expect(audio.muted).toBe(true);
    click('Unmute');
    expect(audio.volume).toBe(0.8);
    expect(audio.muted).toBe(false);
  });
});
