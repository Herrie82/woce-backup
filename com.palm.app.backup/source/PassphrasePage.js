/* Copyright 2026 woce-backup contributors.
 *
 * "Backup passphrase": the passphrase that encrypts the saved passwords in
 * every backup, remembered on this device - see it, set it, change it,
 * forget it.
 *
 * Seeing it takes the screen lock passcode (PIN, password or pattern),
 * checked by luna-authmanager, not by this page: the page asks
 * com.webos.service.auth/matchDevicePasscode for an unlock token and hands
 * the token to the backup service, which spends it with authmanager before
 * it answers with the passphrase. A finger does not do: authmanager never
 * gives a token for a stored secret to a biometric match. There is no
 * authmanager on legacy webOS, so there the passphrase cannot be shown at
 * all (the service says so in canReveal), only changed or forgotten.
 *
 * Changing or forgetting it takes the current passphrase. Someone who no
 * longer knows it sees it first.
 *
 * The passphrase is shown in a dialog that closes itself after
 * REVEAL_SECONDS and whenever the card goes to the background, and is
 * dropped from the page when it does.
 */

enyo.kind({
    name: "PassphrasePage",
    kind: enyo.VFlexBox,

    REVEAL_SECONDS: 30,

    events: {
        onDone: "",
        // The saved state changed: BackupApp re-reads it for the backup prompt.
        onChanged: ""
    },

    components: [
        { kind: "Scroller", flex: 1, components: [
            { kind: "Control", className: "box-center", components: [
                { kind: "RowGroup", caption: $L("Backup passphrase"), components: [
                    { kind: "Item", tapHighlight: false, components: [
                        { name: "statusLabel", className: "enyo-label", content: "" },
                        { name: "statusDetail", className: "category-detail", content: "" }
                    ]}
                ]},
                { name: "showButton", kind: "Button", caption: $L("Show passphrase"),
                  onclick: "showClick", showing: false },
                { name: "setButton", kind: "Button", caption: $L("Save a passphrase"),
                  onclick: "setClick" },
                { name: "forgetButton", kind: "Button", caption: $L("Forget passphrase"),
                  onclick: "forgetClick", showing: false },
                { className: "backup-info-text box",
                  content: $L("With a passphrase saved, backups - the daily one too - include your saved passwords without asking. Backups made before a change still need the passphrase they were made with.") }
            ]}
        ]},

        { kind: "Toolbar", className: "enyo-toolbar-light", components: [
            { kind: "Button", className: "enyo-button-affirmative", style: "width: 300px;",
              caption: $L("Done"), onclick: "doneClick" }
        ]},

        /* Set or change. */
        { name: "setDialog", className: "box-center popup", kind: "ModalDialog", lazy: false,
          caption: $L("Backup passphrase"), components: [
            // A label over each field as well as its hint: the hint goes as
            // soon as there is text, and three filled, masked fields would
            // not say which is which.
            { name: "currentLabel", className: "passphrase-field-label", content: $L("Current passphrase") },
            { name: "currentInput", kind: "RevealPasswordInput", hint: $L("Current passphrase"),
              style: "margin: 0 0 6px;" },
            { className: "passphrase-field-label", content: $L("New passphrase") },
            { name: "newInput", kind: "RevealPasswordInput", hint: $L("New passphrase"),
              style: "margin: 0 0 6px;" },
            { className: "passphrase-field-label", content: $L("New passphrase again") },
            { name: "confirmInput", kind: "RevealPasswordInput", hint: $L("New passphrase again"),
              style: "margin: 0 0 6px;" },
            { name: "setError", className: "backup-info-text", showing: false,
              style: "color: #c00;", content: "" },
            { layoutKind: "HFlexLayout", pack: "center", components: [
                { kind: "Button", flex: 1, caption: $L("Cancel"), onclick: "closeSetDialog",
                  style: "margin-right: 6px" },
                { name: "setSaveButton", kind: "Button", flex: 1, className: "enyo-button-affirmative",
                  caption: $L("Save"), onclick: "setAccept" }
            ]}
        ]},

        /* Forget. */
        { name: "forgetDialog", className: "box-center popup", kind: "ModalDialog", lazy: false,
          caption: $L("Forget passphrase"), components: [
            { className: "backup-info-text",
              content: $L("Backups will ask for a passphrase again. Your existing backups are not changed.") },
            { name: "forgetInput", kind: "RevealPasswordInput", hint: $L("Current passphrase"),
              style: "margin: 10px 0;" },
            { name: "forgetError", className: "backup-info-text", showing: false,
              style: "color: #c00;", content: "" },
            { layoutKind: "HFlexLayout", pack: "center", components: [
                { kind: "Button", flex: 1, caption: $L("Cancel"), onclick: "closeForgetDialog",
                  style: "margin-right: 6px" },
                { kind: "Button", flex: 1, className: "enyo-button-negative",
                  caption: $L("Forget"), onclick: "forgetAccept" }
            ]}
        ]},

        /* The screen lock passcode. Masked, like the lock screen itself. */
        { name: "unlockDialog", className: "box-center popup", kind: "ModalDialog", lazy: false,
          caption: $L("Confirm it's you"), components: [
            { name: "unlockText", className: "backup-info-text", content: "" },
            { name: "passcodeInput", kind: "PasswordInput", hint: "", style: "margin: 10px 0;",
              showing: false, onkeydown: "passcodeKeydown" },
            { name: "patternGrid", showing: false, style: "margin: 10px auto; width: 180px;", components: [
                { layoutKind: "HFlexLayout", components: [
                    { kind: "Button", flex: 1, caption: "1", dot: 0, onclick: "patternTap", className: "pattern-dot" },
                    { kind: "Button", flex: 1, caption: "2", dot: 1, onclick: "patternTap", className: "pattern-dot" },
                    { kind: "Button", flex: 1, caption: "3", dot: 2, onclick: "patternTap", className: "pattern-dot" }
                ]},
                { layoutKind: "HFlexLayout", components: [
                    { kind: "Button", flex: 1, caption: "4", dot: 3, onclick: "patternTap", className: "pattern-dot" },
                    { kind: "Button", flex: 1, caption: "5", dot: 4, onclick: "patternTap", className: "pattern-dot" },
                    { kind: "Button", flex: 1, caption: "6", dot: 5, onclick: "patternTap", className: "pattern-dot" }
                ]},
                { layoutKind: "HFlexLayout", components: [
                    { kind: "Button", flex: 1, caption: "7", dot: 6, onclick: "patternTap", className: "pattern-dot" },
                    { kind: "Button", flex: 1, caption: "8", dot: 7, onclick: "patternTap", className: "pattern-dot" },
                    { kind: "Button", flex: 1, caption: "9", dot: 8, onclick: "patternTap", className: "pattern-dot" }
                ]},
                { name: "patternProgress", className: "category-detail", style: "text-align: center;", content: "" }
            ]},
            { name: "unlockError", className: "backup-info-text", showing: false,
              style: "color: #c00;", content: "" },
            { layoutKind: "HFlexLayout", pack: "center", components: [
                { name: "unlockCancel", kind: "Button", flex: 1, caption: $L("Cancel"),
                  onclick: "closeUnlockDialog", style: "margin-right: 6px" },
                { name: "unlockAccept", kind: "Button", flex: 1, className: "enyo-button-affirmative",
                  caption: $L("Confirm"), onclick: "unlockAccept" }
            ]}
        ]},

        /* The passphrase itself. */
        { name: "revealDialog", className: "box-center popup", kind: "ModalDialog", lazy: false,
          caption: $L("Backup passphrase"), components: [
            { name: "revealText", className: "passphrase-revealed", content: "" },
            { name: "revealNote", className: "backup-info-text", style: "font-size: 0.85em;", content: "" },
            { kind: "Button", caption: $L("Hide"), onclick: "closeRevealDialog", style: "margin-top: 10px" }
        ]},

        { kind: "BackupService", components: [
            { name: "getPassphraseInfo", method: "getPassphraseInfo",
              onSuccess: "infoSuccess", onFailure: "infoFailure" },
            { name: "setPassphrase", method: "setPassphrase",
              onSuccess: "setResponse", onFailure: "setResponse" },
            { name: "forgetPassphrase", method: "forgetPassphrase",
              onSuccess: "forgetResponse", onFailure: "forgetResponse" },
            { name: "revealPassphrase", method: "revealPassphrase",
              onSuccess: "revealResponse", onFailure: "revealResponse" }
        ]},
        { kind: "AuthService", components: [
            { name: "getDeviceLockMode", method: "getDeviceLockMode",
              onSuccess: "lockModeSuccess", onFailure: "lockModeFailure" },
            { name: "matchDevicePasscode", method: "matchDevicePasscode",
              onSuccess: "matchResponse", onFailure: "matchResponse" }
        ]},

        { kind: "ApplicationEvents", onWindowDeactivated: "windowDeactivated" }
    ],

    create: function () {
        this.inherited(arguments);
        this.info = { saved: false, canReveal: false };
        this.pattern = [];
        this.revealTimer = null;
    },

    refresh: function () {
        this.$.getPassphraseInfo.call();
    },

    doneClick: function () {
        this.closeRevealDialog();
        this.doDone();
    },

    /* --------------------------------------------------------- the state */

    infoSuccess: function (inSender, inResponse) {
        if (!inResponse || inResponse.returnValue === false) {
            this.infoFailure(inSender, inResponse);
            return;
        }
        this.info = inResponse;
        this.render();
    },

    infoFailure: function (inSender, inResponse) {
        this.warn("getPassphraseInfo failed", inResponse);
        this.info = { saved: false, canReveal: false };
        this.render();
    },

    render: function () {
        var saved = this.info.saved === true;
        this.$.statusLabel.setContent(saved ? $L("Saved on this device") : $L("Not saved"));
        this.$.statusDetail.setContent(saved
            ? (this.info.savedAt
                ? enyo.macroize($L("Since {$date}"), { date: this.formatDate(this.info.savedAt) })
                : "")
            : $L("You are asked for it at every backup, and the daily backup carries the last saved passwords forward."));
        this.$.showButton.setShowing(saved && this.info.canReveal === true);
        this.$.forgetButton.setShowing(saved);
        this.$.setButton.setCaption(saved ? $L("Change passphrase") : $L("Save a passphrase"));
    },

    formatDate: function (inText) {
        var d = new Date(inText);
        if (isNaN(d.getTime())) {
            return inText;
        }
        try {
            return new enyo.g11n.DateFmt({ date: "medium" }).format(d);
        } catch (e) {
            return d.toLocaleDateString();
        }
    },

    /* ------------------------------------------------------- set / change */

    setClick: function () {
        var saved = this.info.saved === true;
        this.$.setDialog.openAtCenter();
        this.$.currentLabel.setShowing(saved);
        this.$.currentInput.setShowing(saved);
        this.$.currentInput.setValue("");
        this.$.newInput.setValue("");
        this.$.confirmInput.setValue("");
        this.$.setError.hide();
        this.$.setSaveButton.setDisabled(false);
    },

    setAccept: function () {
        var current = this.$.currentInput.getValue();
        var next = this.$.newInput.getValue();
        var again = this.$.confirmInput.getValue();
        if (this.info.saved === true && !current) {
            return this.setFail($L("Enter the current passphrase."));
        }
        if (!next) {
            return this.setFail($L("Enter a new passphrase."));
        }
        if (next !== again) {
            return this.setFail($L("The new passphrases do not match."));
        }
        this.$.setError.hide();
        this.$.setSaveButton.setDisabled(true);
        this.$.setPassphrase.call({ passphrase: next,
                                    currentPassphrase: this.info.saved === true ? current : undefined });
    },

    setFail: function (inText) {
        this.$.setError.setContent(inText);
        this.$.setError.show();
    },

    setResponse: function (inSender, inResponse) {
        this.$.setSaveButton.setDisabled(false);
        if (inResponse && inResponse.returnValue === true) {
            this.closeSetDialog();
            this.doChanged();
            this.refresh();
            return;
        }
        this.setFail(inResponse && inResponse.errorCode === "WRONG_PASSPHRASE"
            ? $L("That is not the current passphrase.")
            : $L("The passphrase could not be saved."));
    },

    closeSetDialog: function () {
        this.$.currentInput.setValue("");
        this.$.newInput.setValue("");
        this.$.confirmInput.setValue("");
        this.$.setDialog.close();
    },

    /* ------------------------------------------------------------- forget */

    forgetClick: function () {
        this.$.forgetDialog.openAtCenter();
        this.$.forgetInput.setValue("");
        this.$.forgetError.hide();
    },

    forgetAccept: function () {
        var current = this.$.forgetInput.getValue();
        if (!current) {
            this.$.forgetError.setContent($L("Enter the current passphrase."));
            this.$.forgetError.show();
            return;
        }
        this.$.forgetPassphrase.call({ currentPassphrase: current });
    },

    forgetResponse: function (inSender, inResponse) {
        if (inResponse && inResponse.returnValue === true) {
            this.closeForgetDialog();
            this.doChanged();
            this.refresh();
            return;
        }
        this.$.forgetError.setContent(inResponse && inResponse.errorCode === "WRONG_PASSPHRASE"
            ? $L("That is not the current passphrase.")
            : $L("The passphrase could not be forgotten."));
        this.$.forgetError.show();
    },

    closeForgetDialog: function () {
        this.$.forgetInput.setValue("");
        this.$.forgetDialog.close();
    },

    /* --------------------------------------------- show: the screen lock */

    showClick: function () {
        this.lockMode = null;
        this.$.unlockDialog.openAtCenter();
        this.$.unlockText.setContent($L("Checking the screen lock..."));
        this.$.passcodeInput.hide();
        this.$.patternGrid.hide();
        this.$.unlockError.hide();
        this.$.unlockAccept.setDisabled(true);
        this.$.getDeviceLockMode.call({});
    },

    lockModeSuccess: function (inSender, inResponse) {
        var mode = inResponse && inResponse.lockMode;
        this.lockMode = mode;
        this.resetUnlockInputs();
        if (mode === "pin" || mode === "password") {
            this.$.unlockText.setContent(mode === "pin"
                ? $L("Enter your screen lock PIN to see the passphrase.")
                : $L("Enter your screen lock password to see the passphrase."));
            this.$.passcodeInput.setHint(mode === "pin" ? $L("PIN") : $L("Password"));
            this.$.passcodeInput.show();
            this.$.unlockAccept.setDisabled(false);
            this.$.passcodeInput.forceFocus();
        } else if (mode === "pattern") {
            this.$.unlockText.setContent($L("Tap the dots of your screen lock pattern in order, then Confirm."));
            this.$.patternGrid.show();
            this.$.unlockAccept.setDisabled(false);
        } else {
            // "none", or a mode this page has no way to enter ("face").
            // Without a passcode there is nothing to prove who holds the
            // phone, and the passphrase stays hidden: same as Android.
            this.$.unlockText.setContent(mode === "none"
                ? $L("Set a screen lock PIN, password or pattern in Settings to see the passphrase.")
                : $L("Your screen lock cannot be confirmed here. Use a PIN, password or pattern to see the passphrase."));
            this.$.unlockAccept.setDisabled(true);
        }
    },

    lockModeFailure: function (inSender, inResponse) {
        this.warn("getDeviceLockMode failed", inResponse);
        this.$.unlockText.setContent($L("The screen lock could not be checked, so the passphrase cannot be shown."));
        this.$.unlockAccept.setDisabled(true);
    },

    resetUnlockInputs: function () {
        this.$.passcodeInput.setValue("");
        this.pattern = [];
        this.$.patternProgress.setContent("");
    },

    patternTap: function (inSender) {
        var dot = inSender.dot;
        // A dot once only, as on the lock screen.
        if (this.pattern.indexOf(dot) === -1) {
            this.pattern.push(dot);
        }
        this.$.patternProgress.setContent(new Array(this.pattern.length + 1).join("● "));
    },

    passcodeKeydown: function (inSender, inEvent) {
        if (inEvent && inEvent.keyCode === 13) {
            this.unlockAccept();
            return true;
        }
    },

    unlockAccept: function () {
        var code = this.lockMode === "pattern"
            ? this.pattern.join("-")
            : this.$.passcodeInput.getValue();
        if (!code) {
            return;
        }
        this.$.unlockAccept.setDisabled(true);
        this.$.unlockError.hide();
        // Cleared by closeUnlockDialog (Cancel, the card going to the
        // background): an answer that arrives after that is dropped, so the
        // passphrase never opens in a card that is no longer in front.
        this.unlockPending = true;
        this.$.matchDevicePasscode.call({ passCode: code });
        this.resetUnlockInputs();
    },

    matchResponse: function (inSender, inResponse) {
        if (!this.unlockPending) {
            // Abandoned: the token is left unspent and expires by itself.
            return;
        }
        if (inResponse && inResponse.returnValue === true && inResponse.unlockToken) {
            this.$.revealPassphrase.call({ token: inResponse.unlockToken });
            return;
        }
        this.unlockPending = false;
        this.$.unlockAccept.setDisabled(false);
        var text;
        if (inResponse && inResponse.lockedOut) {
            text = enyo.macroize($L("Too many tries. Try again in {$seconds} seconds."),
                { seconds: inResponse.lockoutSeconds || 30 });
            this.$.unlockAccept.setDisabled(true);
        } else if (inResponse && typeof inResponse.retriesLeft === "number") {
            text = enyo.macroize($L("That is not it. {$count} tries left before a wait."),
                { count: inResponse.retriesLeft });
        } else {
            text = $L("That is not it.");
        }
        this.$.unlockError.setContent(text);
        this.$.unlockError.show();
    },

    revealResponse: function (inSender, inResponse) {
        if (!this.unlockPending) {
            return;
        }
        this.closeUnlockDialog();
        if (!inResponse || inResponse.returnValue !== true || typeof inResponse.passphrase !== "string") {
            this.warn("revealPassphrase refused", inResponse && inResponse.errorCode);
            this.$.revealText.setContent("");
            this.$.revealNote.setContent($L("The passphrase could not be shown. Try again."));
            this.$.revealDialog.openAtCenter();
            return;
        }
        // Enyo 0.10's setContent escapes HTML, so a passphrase with < or &
        // in it is shown as typed (the UI test pins that).
        this.$.revealText.setContent(inResponse.passphrase);
        this.$.revealNote.setContent(enyo.macroize($L("Hidden again in {$seconds} seconds."),
            { seconds: this.REVEAL_SECONDS }));
        this.$.revealDialog.openAtCenter();
        this.revealTimer = setTimeout(enyo.bind(this, "closeRevealDialog"), this.REVEAL_SECONDS * 1000);
    },

    closeUnlockDialog: function () {
        this.unlockPending = false;
        this.resetUnlockInputs();
        this.$.unlockDialog.close();
    },

    closeRevealDialog: function () {
        if (this.revealTimer) {
            clearTimeout(this.revealTimer);
            this.revealTimer = null;
        }
        this.$.revealText.setContent("");
        if (this.$.revealDialog.showing) {
            this.$.revealDialog.close();
        }
    },

    windowDeactivated: function () {
        // Out of sight is out of the page: nothing revealed waits in a card
        // that someone else brings forward.
        this.closeRevealDialog();
        this.closeUnlockDialog();
    }
});
