import { UserSettings } from '../storage/store';

export class OverlayManager {
  private elementRef: HTMLDivElement | null = null;
  private appSettings: UserSettings;

  constructor(settings: UserSettings) {
    this.appSettings = settings;
  }

  public injectCurtain(): void {
    if (document.getElementById('ns-curtain-layer')) return;

    const shield = document.createElement('div');
    shield.id = 'ns-curtain-layer';
    
    Object.assign(shield.style, {
      position: 'fixed',
      top: '0',
      left: '0',
      width: '100vw',
      height: '100vh',
      backgroundColor: 'rgba(0, 0, 0, 0.98)',
      backdropFilter: 'blur(60px) brightness(0)',
      zIndex: '2147483647',
      display: 'flex',
      flexDirection: 'column',
      justifyContent: 'center',
      alignItems: 'center',
      color: '#FFFFFF',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      pointerEvents: 'all'
    });

    const textIndicator = document.createElement('h2');
    textIndicator.innerText = "Spoiler Protection Engaged";
    textIndicator.style.margin = '0 0 10px 0';
    textIndicator.style.fontSize = '24px';
    textIndicator.style.fontWeight = '600';
    
    const activityIndicator = document.createElement('div');
    activityIndicator.id = 'ns-status-spinner';
    activityIndicator.innerText = "Initializing Sync to Event Origin...";
    activityIndicator.style.fontSize = '14px';
    activityIndicator.style.color = '#AAAAAA';
    activityIndicator.style.marginBottom = '20px';

    shield.appendChild(textIndicator);
    shield.appendChild(activityIndicator);

    const mountTarget = document.body || document.documentElement;
    if (mountTarget) {
      mountTarget.appendChild(shield);
      this.elementRef = shield;
    }
  }

  public updateMessage(text: string): void {
    const spinner = document.getElementById('ns-status-spinner');
    if (spinner) spinner.innerText = text;
  }

  public showFallbackControl(errorMessage: string, fallbackAction: () => void): void {
    this.updateMessage(errorMessage);
    
    if (document.getElementById('ns-bypass-btn')) return;

    const bypassBtn = document.createElement('button');
    bypassBtn.id = 'ns-bypass-btn';
    bypassBtn.innerText = "Watch Stream (Spoilers Hidden)";
    
    Object.assign(bypassBtn.style, {
      padding: '12px 24px',
      backgroundColor: '#00ff66',
      color: '#000000',
      border: 'none',
      borderRadius: '6px',
      fontSize: '14px',
      fontWeight: 'bold',
      cursor: 'pointer',
      boxShadow: '0 4px 12px rgba(0,255,102,0.3)',
      transition: 'transform 0.2s, background-color 0.2s',
      marginTop: '10px'
    });

    bypassBtn.addEventListener('mouseenter', () => { bypassBtn.style.backgroundColor = '#00cc55'; });
    bypassBtn.addEventListener('mouseleave', () => { bypassBtn.style.backgroundColor = '#00ff66'; });
    
    bypassBtn.addEventListener('click', () => {
      fallbackAction();
    });

    if (this.elementRef) {
      this.elementRef.appendChild(bypassBtn);
    }
  }

  public removeCurtain(): void {
    if (this.elementRef && this.elementRef.parentNode) {
      this.elementRef.parentNode.removeChild(this.elementRef);
      this.elementRef = null;
    }
  }
}