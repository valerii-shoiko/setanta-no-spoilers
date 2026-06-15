import { ExtensionStorage, UserSettings } from '../storage/store';
import { DomFilter } from '../spoiler-engine/dom-filter';
import { PlayerDetector, PlayerRef } from '../player-detectors/detector';
import { OverlayManager } from '../overlay/overlay-manager';

class ContentCoordinator {
  private config!: UserSettings;
  private filterEngine!: DomFilter;
  private mediaFinder = new PlayerDetector();
  private shieldLayer: OverlayManager | null = null;
  private dynamicUrlMemory: string = window.location.href;
  private activeEventId: string | null = null;
  private stateCheckInterval: number | null = null;

  public async initialize(): Promise<void> {
    if (!chrome?.storage?.local || !chrome?.runtime?.id) {
      return;
    }

    try {
      this.config = await ExtensionStorage.getSettings();
      this.filterEngine = new DomFilter(this.config);

      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => this.startFilterEngine());
      } else {
        this.startFilterEngine();
      }

      this.evaluateRouteSafety();
      this.registerUrlObserver();
    } catch (err) {
      this.logDebug("Initialization sequence bypassed safely:", err);
    }
  }

  private startFilterEngine(): void {
    if (this.filterEngine) {
      this.filterEngine.start();
    }
  }

  private evaluateRouteSafety(): void {
    const currentEventId = this.extractEventId();
    const path = window.location.pathname;
    const isEventPage = path.includes('/live/') || path.includes('/event/') || path.includes('/video/');

    if (isEventPage && currentEventId) {
      if (this.activeEventId === currentEventId) {
        // Prevent duplicate execution on identical event spaces
        return;
      }
      this.cleanupActiveProtection();
      this.activeEventId = currentEventId;
      this.engageProtectionWorkflow();
    } else {
      this.activeEventId = null;
      this.cleanupActiveProtection();
    }
  }

  private cleanupActiveProtection(): void {
    this.mediaFinder.cancelDiscovery();
    if (this.stateCheckInterval) {
      window.clearInterval(this.stateCheckInterval);
      this.stateCheckInterval = null;
    }
    if (this.shieldLayer) {
      this.shieldLayer.removeCurtain();
      this.shieldLayer = null;
    }
    // Deep sweep to wipe out dangling or orphaned visual layers from the DOM
    const orphans = document.querySelectorAll('#ns-curtain-layer');
    orphans.forEach(el => el.parentNode?.removeChild(el));
  }

  private engageProtectionWorkflow(): void {
    if (!this.shieldLayer) {
      this.shieldLayer = new OverlayManager(this.config);
      if (document.body) {
        this.shieldLayer.injectCurtain();
      } else {
        const mountInterval = window.setInterval(() => {
          if (document.body || document.documentElement) {
            if (this.shieldLayer) this.shieldLayer.injectCurtain();
            window.clearInterval(mountInterval);
          }
        }, 5);
      }
    }

    this.mediaFinder.findActivePlayer(async (playerRef: PlayerRef) => {
      // Clear checking timers if a higher-confidence video node takes over tracking focus
      if (this.stateCheckInterval) {
        window.clearInterval(this.stateCheckInterval);
        this.stateCheckInterval = null;
      }
      
      const media = playerRef.videoElement;
      let checkCount = 0;

      // Force immediate absolute mute initialization on the target node
      media.muted = true;

      this.stateCheckInterval = window.setInterval(() => {
        if (!media || !document.contains(media)) {
          if (this.stateCheckInterval) window.clearInterval(this.stateCheckInterval);
          return;
        }

        // Reinforce mute adjustments throughout checking loops
        media.muted = true;

        const isReadyToSeek = media.readyState >= 1 || (media.seekable && media.seekable.length > 0) || media.duration > 0;

        if (isReadyToSeek) {
          if (this.stateCheckInterval) window.clearInterval(this.stateCheckInterval);
          this.stateCheckInterval = null;
          this.executeSafeRewind(playerRef);
        }

        if (checkCount++ > 40) { // 20-second initialization boundary window
          if (this.stateCheckInterval) window.clearInterval(this.stateCheckInterval);
          this.stateCheckInterval = null;
          this.handleRewindUnavailable("Initialization timeout - stream synchronization pending.");
        }
      }, 500);
    });
  }

  private async executeSafeRewind(player: PlayerRef): Promise<void> {
    const media = player.videoElement;
    const trackingId = this.activeEventId;

    try {
      let targetSeekTime = 0;

      if (this.config.autoResumeEnabled && trackingId) {
        const savedSession = await ExtensionStorage.getSession(trackingId);
        if (savedSession) {
          targetSeekTime = savedSession.position;
          if (this.shieldLayer) this.shieldLayer.updateMessage("Resuming playback from saved progress...");
        }
      }

      if (!this.config.autoRewindEnabled) {
        media.muted = false;
        if (this.shieldLayer) this.shieldLayer.removeCurtain();
        return;
      }

      let attempts = 0;
      const maxAttempts = 15;

      const performSeekOperation = () => {
        if (!media || !document.contains(media)) return;
        
        let earliestTime = 0;
        if (media.seekable && media.seekable.length > 0) {
          earliestTime = media.seekable.start(0);
        }

        const finalSeekTarget = targetSeekTime > earliestTime ? targetSeekTime : earliestTime;

        // Verify if timeline features are bounded to linear streams lacking DVR histories
        const isLiveOnlyWithoutDVR = media.seekable && media.seekable.length > 0 && 
                                     (media.seekable.end(0) - media.seekable.start(0) < 5) && 
                                     !media.duration;

        if (isLiveOnlyWithoutDVR) {
          this.handleRewindUnavailable("Watch from Beginning is not available for this live broadcast.");
          return;
        }

        media.currentTime = finalSeekTarget;
        
        setTimeout(() => {
          const delta = Math.abs(media.currentTime - finalSeekTarget);
          if (delta <= 3.0 || media.currentTime === earliestTime) {
            media.muted = false;
            if (this.shieldLayer) {
              this.shieldLayer.removeCurtain();
              this.shieldLayer = null;
            }
            this.establishSessionBackupCycle(media, trackingId);
          } else if (attempts < maxAttempts) {
            attempts++;
            performSeekOperation();
          } else {
            this.handleRewindUnavailable("Automatic rewind failed to synchronize timeline window.");
          }
        }, 400);
      };

      performSeekOperation();
    } catch (err) {
      this.handleRewindUnavailable("Timeline sync error encountered.");
    }
  }

  private handleRewindUnavailable(reason: string): void {
    if (this.shieldLayer) {
      this.shieldLayer.showFallbackControl(reason, () => {
        this.mediaFinder.cancelDiscovery();
        const videos = document.querySelectorAll('video');
        videos.forEach(v => { v.muted = false; });
        if (this.shieldLayer) {
          this.shieldLayer.removeCurtain();
          this.shieldLayer = null;
        }
      });
    }
  }

  private establishSessionBackupCycle(media: HTMLVideoElement, eventId: string | null): void {
    if (!this.config.autoResumeEnabled || !eventId) return;

    window.setInterval(() => {
      if (media && !media.paused && media.currentTime > 0 && this.activeEventId === eventId) {
        ExtensionStorage.saveSession(eventId, Math.floor(media.currentTime));
      }
    }, 30000);
  }

  private extractEventId(): string | null {
    const contextMatch = window.location.pathname.match(/\/(live|event|video)\/([a-zA-Z0-9_-]+)/);
    return contextMatch ? contextMatch[2] : null;
  }

  private registerUrlObserver(): void {
    window.setInterval(() => {
      if (this.dynamicUrlMemory !== window.location.href) {
        this.dynamicUrlMemory = window.location.href;
        this.evaluateRouteSafety();
      }
    }, 1000);
  }

  private logDebug(message: string, context?: any): void {
    if (this.config?.debugModeEnabled) {
      console.warn(`[No-Spoilers Debug] ${message}`, context || '');
    }
  }
}

const instance = new ContentCoordinator();
instance.initialize();