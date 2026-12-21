/**
 * Sync modal – QR pairing + manual code entry for mobile↔desktop sync.
 *
 * Uses qrcode.react v4.2.0 for QR code rendering.
 * On mount, reads ?pair=CODE from query string and confirms the pairing.
 */

import { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { useStore } from '../store';
import { pullSyncState, isSyncCodeValid, applySyncedState, pushSyncState } from '../api/sync';
import type { SyncState } from '../api/sync';

const MANUAL_MAX_ATTEMPTS = 3;

export function SyncModal({
  isOpen,
  setIsOpen,
}: {
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
}) {
  const [code, setCode] = useState<string>('');
  const [manualCode, setManualCode] = useState<string>('');
  const [manualAttempts, setManualAttempts] = useState<number>(0);
  const [qrData, setQrData] = useState<{ code: string; token: string } | null>(null);
  const [pairingConfirmed, setPairingConfirmed] = useState<boolean>(false);
  const [syncing, setSyncing] = useState<boolean>(false);
  const { notify: storeNotify } = useStore();

  const storeNotifyFn = (msg: string, kind: 'info' | 'success' | 'error' = 'info') => {
    storeNotify?.(msg, kind);
  };

  if (!isOpen) return null;

  // Read ?pair=CODE from URL on mount
  useEffect(() => {
    const search = new URLSearchParams(window.location.search);
    const pair = search.get('pair');
    if (pair) {
      setManualCode(pair);
      setManualAttempts(1);
      // Auto-confirm a valid code by attempting pull
      attemptPairing(pair);
    }
  }, []);

  // When manual code changes, generate QR if it looks like a 6-digit code
  useEffect(() => {
    const val = manualCode.trim();
    if (/^\d{6}$/.test(val)) {
      // Generate QR for this code – we'll pair by pulling state first,
      // then the server will respond with the session info.
      // For now, set the QR to just show the code.
      setQrData(null); // no visual QR needed for manual; we just show the code
      attemptPairing(val);
    } else if (val && !/^\d{6}$/.test(val)) {
      setQrData(null);
    } else {
      setQrData(null);
    }
  }, [manualCode]);

  const attemptPairing = async (code: string) => {
    if (!/^\d{6}$/.test(code)) {
      storeNotifyFn('Invalid pairing code. Please use a 6-digit code.', 'error');
      setManualAttempts(prev => Math.min(prev + 1, MANUAL_MAX_ATTEMPTS));
      return;
    }
    setSyncing(true);
    try {
      const result = await pullSyncState(code);
      // Server returned state – pairing successful
      setPairingConfirmed(true);
      setCode(code);
      storeNotifyFn('Paired successfully! Sync is now active.', 'success');
      // Apply the synced state to local store
      applySyncedState(result.state);
      // Close modal after a moment
      setTimeout(() => {
        setIsOpen(false);
      }, 1500);
    } catch (err: any) {
      const msg = err?.error || ' pairing failed. Please check the code and try again.';
      storeNotifyFn(`Pairing failed${msg}`, 'error');
      setManualAttempts(prev => Math.min(prev + 1, MANUAL_MAX_ATTEMPTS));
      if (manualAttempts >= MANUAL_MAX_ATTEMPTS) {
        setTimeout(() => setIsOpen(false), 500);
      }
    } finally {
      setSyncing(false);
    }
  };

  const handleManualEnter = async (e: React.KeyboardEvent) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const code = manualCode.trim();
    if (!code) return;
    attemptPairing(code);
  };

  const handlePush = async () => {
    if (!code) return;
    setSyncing(true);
    try {
      // Collect current client state – in a real app these would come from the store
      const state: SyncState = {
        likedSongs: [],
        playlists: {},
        followedArtists: [],
        listeningHistory: [],
        tasteDNA: {},
      };
      const result = await pushSyncState(code, code, state);
      applySyncedState(result.state);
      storeNotifyFn('Push sent.', 'success');
    } catch (err: any) {
      storeNotifyFn(`Push failed: ${err?.error || ''}`, 'error');
    } finally {
      setSyncing(false);
    }
  };

  if (pairingConfirmed) {
    return (
      <div className="fixed inset-0 bg-black/60 backdrop-blur z-50 flex items-center justify-center">
        <div className="bg-[var(--surface-0)] rounded-2xl p-8 max-w-sm w-full border border-[var(--border)]">
          <h2 className="text-xl font-bold mb-4">Synced!</h2>
          <p className="text-[var(--text-muted)] mb-6">
            Your devices are now in sync. Library, playlists and history have been merged.
          </p>
          <button
            onClick={() => setIsOpen(false)}
            className="btn btn-primary w-full"
          >
            Close
          </button>
        </div>
      </div>
    );
  }

  // No valid 6-digit code yet – show QR + manual entry
  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur z-50 flex items-center justify-center">
      <div className="bg-[var(--surface-0)] rounded-2xl p-8 max-w-sm w-full border border-[var(--border)]">
        <h2 className="text-xl font-bold mb-6">Sync Desktop with Mobile</h2>

        {/* QR code section – show a placeholder when we have a code to share */}
        {qrData ? (
          <div className="mb-6">
            <QRCodeSVG value={code} size={160} />
            <p className="mt-2 text-xs text-[var(--text-muted)] center-block">
              Share this code on your phone
            </p>
          </div>
        ) : (
          <div className="mb-4 text-center">
            <span className="text-[var(--text-muted)] text-sm">
              Or enter the 6-digit code shown on your phone:
            </span>
            <input
              value={manualCode}
              onChange={(e) => setManualCode(e.target.value)}
              onKeyDown={handleManualEnter}
              type="text"
              inputMode="numeric"
              maxLength={6}
              className="mt-2 block w-full rounded-xl border border-[var(--border)] px-4 py-3 text-3xl text-center font-mono focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
              placeholder="123456"
            />
          </div>
        )}

        {/* Status line */}
        {isSyncCodeValid(code) ? (
          <p className="mt-3 text-sm text-emerald-400">
            Code is valid and ready for sync.
          </p>
        ) : (
          <p className="mt-3 text-sm text-[var(--text-muted)]">
            Enter a 6-digit pairing code to begin sync.
          </p>
        )}

        {/* Buttons */}
        <div className="mt-6 flex flex-col sm:flex-row gap-3">
          {code ? (
            <button
              onClick={handlePush}
              disabled={syncing}
              className="flex-1 btn btn-secondary"
            >
              {syncing ? 'Syncing…' : 'Push to Mobile'}
            </button>
          ) : null}
          <button
            onClick={() => setIsOpen(false)}
            disabled={syncing}
            className="flex-1 btn btn-outline"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
