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
    const host = window.location.hostname;
    const path = window.location.pathname;
    const currentEventId = this.extractEventId();

    let isEventPage = false;

    if (host.includes('setantasports.com')) {
      isEventPage = path.includes('/live/') || path.includes('/event/') || path.includes('/video/');
    } else if (host.includes('megogo.net')) {
      const isWatchSection = path.includes('/sport') || path.includes('/live') || path.includes('/tv') || path.includes('/player');
      const isPreviewSection = /\/(view|movie|show|details)\//i.test(path);
      isEventPage = isWatchSection && !isPreviewSection;
    }

    if (isEventPage && currentEventId) {
      if (this.activeEventId === currentEventId) {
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
      if (this.stateCheckInterval) {
        window.clearInterval(this.stateCheckInterval);
        this.stateCheckInterval = null;
      }
      
      const media = playerRef.videoElement;
      let checkCount = 0;
      media.muted = true;

      this.stateCheckInterval = window.setInterval(() => {
        if (!media || !document.contains(media)) {
          if (this.stateCheckInterval) window.clearInterval(this.stateCheckInterval);
          return;
        }

        media.muted = true;

        // Ensure streaming metrics have moved clear of zero values before executing seeks
        const isActivelyStreaming = media.currentTime > 0.1 && media.readyState >= 2;
        const hasSeekableRanges = media.seekable && media.seekable.length > 0;

        if (isActivelyStreaming && hasSeekableRanges) {
          window.clearInterval(this.stateCheckInterval!);
          this.stateCheckInterval = null;
          this.executeSafeRewind(playerRef);
        }

        if (checkCount++ > 50) {
          window.clearInterval(this.stateCheckInterval!);
          this.stateCheckInterval = null;
          this.handleRewindUnavailable("Initialization timeout - stream timeline pending.");
        }
      }, 500);
    });
  }

  private async executeSafeRewind(player: PlayerRef): Promise<void> {
    const media = player.videoElement;
    const trackingId = this.activeEventId;

    try {
      let targetSeekTime = -1;

      if (this.config.autoResumeEnabled && trackingId) {
        const savedSession = await ExtensionStorage.getSession(trackingId);
        if (savedSession) {
          targetSeekTime = savedSession.position;
          if (this.shieldLayer) this.shieldLayer.updateMessage("Resuming playback from saved progress...");
        }
      }

      if (!this.config.autoRewindEnabled && targetSeekTime === -1) {
        media.muted = false;
        if (this.shieldLayer) this.shieldLayer.removeCurtain();
        return;
      }

      let attempts = 0;
      const maxAttempts = 40;

      const performSeekOperation = () => {
        if (!media || !document.contains(media)) return;

        // Force a strict pause boundary state to break out of internal live-sync timers
        media.pause();
        media.muted = true;

        let earliestTime = 0;
        let latestTime = 0;
        
        if (media.seekable && media.seekable.length > 0) {
          earliestTime = media.seekable.start(0);
          latestTime = media.seekable.end(0);
        }

        if (latestTime > 0 && (latestTime - earliestTime < 15) && !media.duration) {
          this.handleRewindUnavailable("Watch from Beginning is not available for this live broadcast.");
          return;
        }

        const safeStartTarget = earliestTime + 2.0;
        const finalSeekTarget = targetSeekTime > safeStartTarget ? targetSeekTime : safeStartTarget;

        media.currentTime = finalSeekTarget;
        attempts++;

        setTimeout(() => {
          const delta = Math.abs(media.currentTime - finalSeekTarget);
          
          if (delta <= 4.0) {
            // PASS TO PASSIVE MONITOR: Verify that the playhead holds its position without snapping back
            this.verifySeekStability(media, finalSeekTarget, trackingId);
          } else if (attempts < maxAttempts) {
            performSeekOperation();
          } else {
            this.handleRewindUnavailable("Automatic rewind failed. Live timeline constraints enforced.");
          }
        }, 200);
      };

      performSeekOperation();

    } catch (err) {
      this.handleRewindUnavailable("Timeline sync error encountered.");
    }
  }

  private verifySeekStability(media: HTMLVideoElement, expectedTime: number, trackingId: string | null): void {
    let checkTicks = 0;
    const totalRequiredTicks = 15; // Requires 1.5 seconds of clean, un-interrupted position verification
    
    // Safety flag block preventing duplicate overlapping monitor ticks
    if ((media as any).__ns_verifying) return;
    (media as any).__ns_verifying = true;

    this.updateMessage("Verifying buffer alignment stability...");

    const verificationInterval = window.setInterval(() => {
      if (!media || !document.contains(media)) {
        window.clearInterval(verificationInterval);
        return;
      }

      const delta = Math.abs(media.currentTime - expectedTime);

      // CATCH SNAP-BACK: If the streaming library forces a live snap, catch it and force a re-seek
      if (delta > 10.0) {
        window.clearInterval(verificationInterval);
        (media as any).__ns_verifying = false;
        this.logDebug("Snap-back caught! Restarting rewind logic loop boundaries.");
        
        const playerRef: PlayerRef = { videoElement: media, type: 'unknown' };
        this.executeSafeRewind(playerRef);
        return;
      }

      // Maintain explicit player pause states during monitoring actions
      if (!media.paused) media.pause();
      media.muted = true;

      checkTicks++;
      if (checkTicks >= totalRequiredTicks) {
        window.clearInterval(verificationInterval);
        (media as any).__ns_verifying = false;
        
        // Handshake Verified: Start video playback safely
        media.play().then(() => {
          setTimeout(() => {
            media.muted = false;
            if (this.shieldLayer) {
              this.shieldLayer.removeCurtain();
              this.shieldLayer = null;
            }
            this.establishSessionBackupCycle(media, trackingId);
          }, 300);
        }).catch(() => {
          media.muted = false;
          if (this.shieldLayer) {
            this.shieldLayer.removeCurtain();
            this.shieldLayer = null;
          }
        });
      }
    }, 100);
  }

  private updateMessage(text: string): void {
    if (this.shieldLayer) {
      this.shieldLayer.updateMessage(text);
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
      }    }, 30000);
  }

  private extractEventId(): string | null {
    const host = window.location.hostname;
    const path = window.location.pathname;

    if (host.includes('setantasports.com')) {
      const contextMatch = path.match(/\/(live|event|video)\/([a-zA-Z0-9_-]+)/);
      return contextMatch ? contextMatch[2] : null;
    } else if (host.includes('megogo.net')) {
      const segments = path.split('/').filter(Boolean);
      return segments.length > 0 ? segments[segments.length - 1] : 'megogo_stream';
    }
    return null;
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