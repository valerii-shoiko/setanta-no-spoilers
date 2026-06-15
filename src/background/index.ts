chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === chrome.runtime.OnInstalledReason.INSTALL) {
    console.log("Setanta Sports No-Spoilers extension initialized successfully.");
  }
});