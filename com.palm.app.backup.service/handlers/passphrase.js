/* The saved backup passphrase: see it, set it, change it, forget it.
 *
 *   getPassphraseInfo  {}                                  -> {saved, savedAt, passphraseId, canReveal}
 *   setPassphrase      {passphrase, currentPassphrase?}    -> {saved: true, passphraseId}
 *   forgetPassphrase   {currentPassphrase}                 -> {saved: false}
 *   revealPassphrase   {token}                             -> {passphrase}
 *
 * Changing or forgetting a saved passphrase takes the current one, so that
 * whoever picks up an unlocked phone cannot quietly swap it for theirs. A
 * user who no longer knows it sees it first, with the screen lock passcode.
 *
 * revealPassphrase is the one place the passphrase leaves this service. The
 * app shows the screen lock passcode to luna-authmanager
 * (com.webos.service.auth/matchDevicePasscode) and gets an unlock token; it
 * hands the token here, and this service - not the app - spends it with
 * purpose "reveal" on behalf of the bus name that asked. authmanager allows
 * that for this service and the Wi-Fi service alone, once per token, within
 * 30 s, and never for a token a finger or a face won. On legacy webOS there
 * is no authmanager and so no reveal: canReveal says so.
 *
 * Every method is the Backup app's alone: the ACG group says so
 * (backup-service.passphrase, oem), and so does the check below, since a
 * token proves who showed the passcode, not that they may read our secret.
 */
/*global Future, logger, passphraseStore, platform, system, redactText */

var passphraseHandlers = (function () {
    var that = {};

    var APP_ID = "com.palm.app.backup";
    var AUTH_SERVICE = "com.webos.service.auth";

    // The Backup app, by any of the names it may call from: its id, a WAM
    // per-window name ("com.palm.app.backup-<n>"), or on legacy webOS the
    // application id the LunaSysMgr client carries.
    that.isBackupApp = function (message) {
        var name;
        try {
            name = system.getStartedBy(message);
        } catch (err) {
            return false;
        }
        return name === APP_ID || (typeof name === "string" && name.indexOf(APP_ID + "-") === 0);
    };

    // Fails the future: the only way an error reaches the caller. The
    // mojoservice controller (controller_command.js _reply) sends any normal
    // result with returnValue forced to true, so a {returnValue: false}
    // result arrives as a success; a failed future goes out as returnValue
    // false with the Error's message and errorCode.
    that.fail = function (future, text, code) {
        var err = new Error(text);
        err.errorCode = code || "NOT_ALLOWED";
        future.exception = err;
    };
    that.refuse = that.fail;

    // Direct, with no root-helper fallback (system.palmcallDirect): the
    // helper's luna-send would put the token on a command line, and present
    // it under another bus name, which authmanager refuses anyway.
    that.consumeToken = function (token, requester) {
        var future = system.palmcallDirect(AUTH_SERVICE, "consumeUnlockToken",
            { token: token, requester: requester, purpose: "reveal" });
        var out = new Future();
        future.then(this, function (f) {
            var valid = false;
            try {
                var result = f.result;
                valid = !!(result && result.returnValue === true && result.valid === true);
            } catch (err) {
                logger.warn("consumeUnlockToken failed:", redactText(err.message || err));
                valid = false;
            }
            f.result = valid;
        });
        out.nest(future);
        return out;
    };

    return that;
}());

function GetPassphraseInfoAssistant() {
    this.run = function (future) {
        if (!passphraseHandlers.isBackupApp(this.controller.message)) {
            passphraseHandlers.refuse(future, "Only the Backup app may ask");
            return;
        }
        var chain = passphraseStore.info();
        chain.then(this, function (f) {
            var info = f.result;
            f.result = {
                returnValue:  true,
                saved:        info.saved,
                savedAt:      info.savedAt,
                passphraseId: info.passphraseId,
                // There is no luna-authmanager on legacy webOS, so nothing
                // can vouch for the passcode there.
                canReveal:    info.saved && platform.isModernBus()
            };
        });
        future.nest(chain);
    };
}

/* Checks currentPassphrase against the saved one, when there is one, then
 * runs next(). Answers a wrong or missing one itself.
 */
function withCurrentPassphrase(future, args, next) {
    // An explicit scope: this is a plain function, and Foundations asserts
    // that the scope it is handed is an object.
    var chain = passphraseStore.load();
    chain.then(passphraseHandlers, function (f) {
        var saved = f.result;
        if (saved !== null && !passphraseStore.equals(args.currentPassphrase, saved)) {
            logger.warn("Saved passphrase not changed: the current one did not match");
            passphraseHandlers.fail(f, "That is not the saved passphrase.", "WRONG_PASSPHRASE");
            return;
        }
        f.nest(next(saved !== null));
    });
    future.nest(chain);
}

function SetPassphraseAssistant() {
    this.run = function (future) {
        var args = this.controller.args || {};
        if (!passphraseHandlers.isBackupApp(this.controller.message)) {
            passphraseHandlers.refuse(future, "Only the Backup app may set the passphrase");
            return;
        }
        if (typeof args.passphrase !== "string" || args.passphrase.length === 0) {
            passphraseHandlers.refuse(future, "A passphrase is required", "BAD_ARGUMENT");
            return;
        }
        withCurrentPassphrase(future, args, function (hadOne) {
            var s = passphraseStore.save(args.passphrase);
            s.then(passphraseHandlers, function (f) {
                var result = f.result;
                f.result = { returnValue: true, saved: true, passphraseId: result.passphraseId,
                             replaced: hadOne };
            });
            return s;
        });
    };
}

function ForgetPassphraseAssistant() {
    this.run = function (future) {
        var args = this.controller.args || {};
        if (!passphraseHandlers.isBackupApp(this.controller.message)) {
            passphraseHandlers.refuse(future, "Only the Backup app may forget the passphrase");
            return;
        }
        withCurrentPassphrase(future, args, function () {
            var s = passphraseStore.forget();
            s.then(passphraseHandlers, function (f) {
                var result = f.result;
                f.result = { returnValue: true, saved: false };
            });
            return s;
        });
    };
}

function RevealPassphraseAssistant() {
    this.run = function (future) {
        var args = this.controller.args || {};
        var message = this.controller.message;
        if (!passphraseHandlers.isBackupApp(message)) {
            passphraseHandlers.refuse(future, "Only the Backup app may see the passphrase");
            return;
        }
        if (!platform.isModernBus()) {
            passphraseHandlers.refuse(future,
                "This device has no screen lock service to confirm it is you.", "UNSUPPORTED");
            return;
        }
        // The exact bus name that showed the passcode: authmanager bound the
        // token to it. Not getStartedBy, which falls back to the application
        // id and would name someone the token was never issued to.
        var requester = message.senderServiceName && message.senderServiceName();
        if (typeof args.token !== "string" || args.token.length === 0 || !requester) {
            passphraseHandlers.refuse(future, "A token from the screen lock passcode is required",
                "BAD_ARGUMENT");
            return;
        }

        var chain = passphraseHandlers.consumeToken(args.token, requester);
        chain.then(this, function (f) {
            if (f.result !== true) {
                logger.warn("Passphrase not shown: the unlock token was not accepted");
                passphraseHandlers.fail(f, "The screen lock passcode could not be confirmed. Try again.",
                    "NOT_CONFIRMED");
                return;
            }
            var load = passphraseStore.load();
            load.then(this, function (lf) {
                var saved = lf.result;
                if (saved === null) {
                    passphraseHandlers.fail(lf, "No passphrase is saved on this device.", "NOT_SAVED");
                    return;
                }
                logger.log("Backup passphrase shown to", requester);
                lf.result = { returnValue: true, passphrase: saved };
            });
            f.nest(load);
        });
        future.nest(chain);
    };
}
