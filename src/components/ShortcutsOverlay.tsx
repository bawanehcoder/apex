'use client';

import { useEffect } from 'react';
import { SHORTCUT_HELP } from '@/hooks/useShortcuts';

interface Props {
  open: boolean;
  onClose: () => void;
}

export function ShortcutsOverlay({ open, onClose }: Props) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="overlay" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="shortcuts-modal" role="dialog" aria-label="Keyboard shortcuts">
        <div className="settings-head">
          <div className="settings-title">Keyboard Shortcuts</div>
          <button className="modal-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="shortcuts-body">
          {SHORTCUT_HELP.map((row) => (
            <div key={row.keys} className="shortcut-row">
              <kbd>{row.keys}</kbd>
              <span>{row.desc}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
