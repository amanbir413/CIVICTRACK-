(() => {
    const button = document.getElementById("pwaInstallButton");
    const status = document.getElementById("pwaInstallStatus");
    const iosHelp = document.getElementById("pwaIosHelp");
    let promptEvent = null;
    const tr = value => window.civicI18n?.translate(value) || value;
    const say = value => { if (status) status.textContent = tr(value); };
    if ("serviceWorker" in navigator && (window.isSecureContext || location.hostname === "localhost")) {
        window.addEventListener("load", () => navigator.serviceWorker.register("/service-worker.js", { scope: "/" }).catch(() => say("Offline startup could not be enabled in this browser.")), { once: true });
    }
    const standalone = window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true;
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    if (iosHelp && ios && !standalone) iosHelp.hidden = false;
    if (standalone) say("CivicTrack is installed on this device. Online access is required for reports and account features.");
    window.addEventListener("beforeinstallprompt", event => { event.preventDefault(); promptEvent = event; if (button) button.hidden = false; });
    button?.addEventListener("click", async () => {
        if (!promptEvent) return;
        await promptEvent.prompt();
        const result = await promptEvent.userChoice;
        promptEvent = null;
        button.hidden = true;
        say(result.outcome === "accepted" ? "CivicTrack was installed." : "Install was cancelled. You can use your browser menu to install later.");
    });
    window.addEventListener("appinstalled", () => { if (button) button.hidden = true; say("CivicTrack is installed on this device. Online access is required for reports and account features."); });
    window.addEventListener("offline", () => say("You are offline. Reconnect to use reports and account actions."));
    window.addEventListener("online", () => say("Install CivicTrack from your browser's Install app menu. Reporting and account features need an internet connection."));
    window.civicI18n?.localize(document.getElementById("pwaInstallPanel"));
})();
