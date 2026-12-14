import { create } from 'zustand';
import { User, Role } from '../types';

interface AuthState {
  user: User | null;
  token: string | null;
  permissions: string[];
  isAuthenticated: boolean;
  pinWeak: boolean;                       // Server hat beim Login gemeldet: PIN ist zu einfach
  setPinWeak: (weak: boolean) => void;
  setAuth: (user: User, token: string, permissions: string[], pinWeak?: boolean) => void;
  clearAuth: () => void;
  hasPermission: (permission: string) => boolean;
  hasRole: (...roles: Role[]) => boolean;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: (() => {
    try {
      const stored = localStorage.getItem('orderdesk_user');
      return stored ? JSON.parse(stored) : null;
    } catch { return null; }
  })(),
  token: localStorage.getItem('orderdesk_token'),
  permissions: (() => {
    try {
      const stored = localStorage.getItem('orderdesk_permissions');
      return stored ? JSON.parse(stored) : [];
    } catch { return []; }
  })(),
  isAuthenticated: !!localStorage.getItem('orderdesk_token'),
  pinWeak: localStorage.getItem('orderdesk_pin_weak') === '1',
  setPinWeak: (weak) => {
    if (weak) localStorage.setItem('orderdesk_pin_weak', '1'); else localStorage.removeItem('orderdesk_pin_weak');
    set({ pinWeak: weak });
  },

  setAuth: (user, token, permissions, pinWeak = false) => {
    if (pinWeak) localStorage.setItem('orderdesk_pin_weak', '1'); else localStorage.removeItem('orderdesk_pin_weak');
    localStorage.setItem('orderdesk_token', token);
    localStorage.setItem('orderdesk_user', JSON.stringify(user));
    localStorage.setItem('orderdesk_permissions', JSON.stringify(permissions));
    set({ user, token, permissions, isAuthenticated: true, pinWeak });
  },

  clearAuth: () => {
    localStorage.removeItem('orderdesk_token');
    localStorage.removeItem('orderdesk_user');
    localStorage.removeItem('orderdesk_permissions');
    localStorage.removeItem('orderdesk_pin_weak');
    set({ user: null, token: null, permissions: [], isAuthenticated: false, pinWeak: false });
  },

  hasPermission: (permission) => get().permissions.includes(permission),
  hasRole: (...roles) => !!get().user && roles.includes(get().user!.role),
}));
