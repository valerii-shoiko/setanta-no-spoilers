export interface UserSettings {
  spoilerProtectionEnabled: boolean;
  autoRewindEnabled: boolean;
  autoResumeEnabled: boolean;
  debugModeEnabled: boolean;
  overlayOpacity: number;
}

export interface SessionProgress {
  eventId: string;
  position: number;
  timestamp: number;
}

const DEFAULT_SETTINGS: UserSettings = {
  spoilerProtectionEnabled: true,
  autoRewindEnabled: true,
  autoResumeEnabled: true,
  debugModeEnabled: false,
  overlayOpacity: 1.0
};

export class ExtensionStorage {
  public static async getSettings(): Promise<UserSettings> {
    const res = await chrome.storage.local.get('settings');
    return { ...DEFAULT_SETTINGS, ...res.settings };
  }

  public static async saveSettings(settings: UserSettings): Promise<void> {
    await chrome.storage.local.set({ settings });
  }

  public static async saveSession(eventId: string, position: number): Promise<void> {
    const session: SessionProgress = { eventId, position, timestamp: Date.now() };
    await chrome.storage.local.set({ [`session_${eventId}`]: session });
  }

  public static async getSession(eventId: string): Promise<SessionProgress | null> {
    const key = `session_${eventId}`;
    const res = await chrome.storage.local.get(key);
    return res[key] || null;
  }
}