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

        media.pause();
        media.muted = true;

        let earliestTime = 0;
        let latestTime = 0;
        
        if (media.seekable && media.seekable.length > 0) {
          earliestTime = media.seekable.start(0);
          latestTime = media.seekable.end(media.seekable.length - 1);
        } else {
          latestTime = media.currentTime;
        }

        const totalBufferDuration = latestTime - earliestTime;

        if (latestTime > 0 && (totalBufferDuration < 15) && !media.duration) {
          this.handleRewindUnavailable("Watch from Beginning is not available for this live broadcast.");
          return;
        }

        // Check if native UI controls can handle the seek interaction directly
        if (targetSeekTime === -1 && this.tryTriggerNativeUiRewind()) {
          this.logDebug("Native player UI rewind operation triggered successfully.");
          this.verifySeekStability(media, media.currentTime, trackingId);
          return;
        }

        // Default fallback to rolling buffer edge
        let finalSeekTarget = earliestTime + 2.0;

        if (targetSeekTime > finalSeekTarget) {
          finalSeekTarget = targetSeekTime;
        } else {
          // EXTRACT FROM PLAYER UI: Look inside the active player components to isolate the target match boundary
          const uiStartPoint = this.getStartPointFromPlayerUi(earliestTime, latestTime);
          if (uiStartPoint !== null) {
            finalSeekTarget = uiStartPoint;
          } else {
            // Secondary Wall-Clock Scraper Fallback if UI markers haven't fully initialized
            const elapsedSeconds = this.getProgramElapsedSeconds();
            if (elapsedSeconds !== null && latestTime > 0) {
              const programStartTarget = latestTime - elapsedSeconds;
              if (programStartTarget > earliestTime && programStartTarget < latestTime) {
                finalSeekTarget = programStartTarget;
              }
            }
          }
        }

        media.currentTime = finalSeekTarget;
        attempts++;

        setTimeout(() => {
          const delta = Math.abs(media.currentTime - finalSeekTarget);
          
          if (delta <= 4.0) {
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

  // Scrapes Megogo's custom control bar nodes to pinpoint event boundaries
  private getStartPointFromPlayerUi(earliestTime: number, latestTime: number): number | null {
    const totalBuffer = latestTime - earliestTime;
    if (totalBuffer <= 0) return null;

    // APPROACH 1: Bounding Rect Timeline Segment Scraper
    // Tracks individual show blocks directly mapped inside the continuous progress bar slider
    const mainTimelineTrack = document.querySelector('[class*="timeline__track"], [class*="progress-track"], .player-timeline__main');
    const activeShowSegment = document.querySelector('[class*="timeline__program_current"], [class*="segment_active"], [class*="current-program-marker"]');

    if (mainTimelineTrack && activeShowSegment) {
      const trackBounds = mainTimelineTrack.getBoundingClientRect();
      const segmentBounds = activeShowSegment.getBoundingClientRect();
      if (trackBounds.width > 0) {
        const percentageOffset = (segmentBounds.left - trackBounds.left) / trackBounds.width;
        const calculatedTarget = earliestTime + (percentageOffset * totalBuffer);
        if (calculatedTarget >= earliestTime && calculatedTarget <= latestTime) {
          this.logDebug(`Isolated starting frame from timeline slider segments: ${calculatedTarget}`);
          return calculatedTarget;
        }
      }
    }

    // APPROACH 2: Active Player EPG Progress Percentage Decoder
    // Locates mini progress bar lines embedded inside the active channel schedule overlays
    const activeEpgCard = document.querySelector('[class*="epg-item_current"], [class*="program_active"], [class*="player-epg__item_active"], [class*="current-item"]');
    if (activeEpgCard) {
      const fillIndicator = activeEpgCard.querySelector('[class*="progress-bar__fill"], [class*="fill"], [class*="progress"], [style*="width"]');
      if (fillIndicator) {
        const widthStyle = (fillIndicator as HTMLElement).style.width || '';
        const percentageFilled = parseFloat(widthStyle);

        if (!isNaN(percentageFilled) && percentageFilled > 0 && percentageFilled <= 100) {
          // Parse duration parameters if provided, otherwise estimate based on a standard 90-120 min sports broadcast block
          let eventTotalDurationSeconds = 2 * 3600; // 2 hour baseline default fallback
          const durationText = activeEpgCard.textContent?.match(/\b(\d+)\s*(?:мин|min)\b/i);
          if (durationText) {
            eventTotalDurationSeconds = parseInt(durationText[1], 10) * 60;
          }

          const elapsedSeconds = (percentageFilled / 100) * eventTotalDurationSeconds;
          const calculatedTarget = latestTime - elapsedSeconds;
          if (calculatedTarget >= earliestTime && calculatedTarget <= latestTime) {
            this.logDebug(`Isolated starting point from internal player EPG filled ratio (${percentageFilled}%): ${calculatedTarget}`);
            return calculatedTarget;
          }
        }
      }
    }

    // APPROACH 3: Player Title Bar Elapsed Counter
    // Extracts elapsed time readouts (e.g. "45:20") written inside active control tags
    const elapsedControlText = document.querySelector('[class*="player-header__time-elapsed"], [class*="epg-time__elapsed"]');
    if (elapsedControlText) {
      const durationTokens = (elapsedControlText as HTMLElement).innerText?.trim().split(':');
      if (durationTokens && durationTokens.length >= 2) {
        const parsedMinutes = parseInt(durationTokens[0], 10);
        const parsedSeconds = parseInt(durationTokens[1], 10);
        const totalElapsedSeconds = (parsedMinutes * 60) + parsedSeconds;
        if (totalElapsedSeconds > 0 && totalElapsedSeconds < 5 * 3600) {
          return latestTime - totalElapsedSeconds;
        }
      }
    }

    return null;
  }

  // Searches for a native click target that rewinds to the beginning of the program
  private tryTriggerNativeUiRewind(): boolean {
    const actionKeywords = ['сначала', 'спочатку', 'с начала', 'start over', 'watch from start', 'начать сначала'];
    
    // Query active layout elements that look like actionable control buttons
    const structuralTargets = document.querySelectorAll('[class*="player"] button, [class*="player"] div, [class*="epg"] div, [class*="control"] button');
    
    for (const target of Array.from(structuralTargets)) {
      const el = target as HTMLElement;
      const textValue = el.innerText?.toLowerCase().trim() || '';
      
      if (textValue.length > 0 && actionKeywords.some(keyword => textValue === keyword || textValue.includes(keyword))) {
        // Confirm it isn't a top-level unclickable heading block
        if (el.tagName === 'BUTTON' || el.onclick || el.classList.contains('clickable') || window.getComputedStyle(el).cursor === 'pointer') {
          this.logDebug(`Native UI rewind target isolated: "${textValue}". Simulating mouse interaction click event.`);
          el.click();
          return true;
        }
      }
    }
    return false;
  }

  private verifySeekStability(media: HTMLVideoElement, expectedTime: number, trackingId: string | null): void {
    let checkTicks = 0;
    const totalRequiredTicks = 15;
    
    if ((media as any).__ns_verifying) return;
    (media as any).__ns_verifying = true;

    this.updateMessage("Verifying buffer alignment stability...");

    const verificationInterval = window.setInterval(() => {
      if (!media || !document.contains(media)) {
        window.clearInterval(verificationInterval);
        return;
      }

      const delta = Math.abs(media.currentTime - expectedTime);

      if (delta > 15.0) {
        window.clearInterval(verificationInterval);
        (media as any).__ns_verifying = false;
        this.logDebug("Snap-back caught! Restarting rewind logic loop boundaries.");
        
        const playerRef: PlayerRef = { videoElement: media, type: 'unknown' };
        this.executeSafeRewind(playerRef);
        return;
      }

      if (!media.paused) media.pause();
      media.muted = true;

      checkTicks++;
      if (checkTicks >= totalRequiredTicks) {
        window.clearInterval(verificationInterval);
        (media as any).__ns_verifying = false;
        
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

  private getProgramElapsedSeconds(): number | null {
    const now = new Date();
    const timeRegex = /\b([01]?\d|2[0-3]):([0-5]\d)\b/;

    const targetSelectors = [
      '.video-details__time',
      '.epg-item_current .epg-item__time',
      '.epg-item_current',
      '.player-epg__current-time',
      '.schedule-time',
      '.program-time',
      '.player-header__desc',
      '[class*="epg"] [class*="time"]',
      '[class*="schedule"] [class*="time"]',
      '.active [class*="time"]'
    ];

    for (const selector of targetSelectors) {
      const el = document.querySelector(selector);
      if (el) {
        const text = (el as HTMLElement).innerText?.trim() || '';
        const match = text.match(timeRegex);
        if (match) {
          const hours = parseInt(match[1], 10);
          const minutes = parseInt(match[2], 10);
          const startTime = new Date(now);
          startTime.setHours(hours, minutes, 0, 0);

          if (startTime.getTime() > now.getTime() && startTime.getHours() > 20 && now.getHours() < 4) {
            startTime.setDate(startTime.getDate() - 1);
          }

          const elapsed = (now.getTime() - startTime.getTime()) / 1000;
          if (elapsed > 0 && elapsed < 6 * 3600) {
            return elapsed;
          }
        }
      }
    }
    return null;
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
      }
    }, 30000);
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