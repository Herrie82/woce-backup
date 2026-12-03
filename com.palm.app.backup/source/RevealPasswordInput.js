/* Copyright 2026 woce-backup contributors.
 *
 * A PasswordInput with a Show / Hide control inside it, for the passphrase
 * fields: a long passphrase typed blind on a phone keyboard is how a backup
 * ends up under one nobody can repeat.
 *
 * Local to the app rather than the framework's own `revealable` option,
 * because this app also runs on the TouchPad's stock Enyo 0.10, which will
 * never have it. Enyo's Input puts child components into an HFlexBox next to
 * the field, so the control sits inside the field's frame.
 *
 * Masked again whenever the value is set empty, which is how every dialog
 * here clears its fields when it closes, so a revealed passphrase is never
 * waiting in a dialog that is opened later.
 */

enyo.kind({
    name: "RevealPasswordInput",
    kind: "PasswordInput",

    published: {
        revealed: false
    },

    components: [
        { name: "revealToggle", className: "password-reveal-toggle", content: $L("Show"),
          onclick: "toggleRevealed" }
    ],

    create: function () {
        this.inherited(arguments);
        this.revealedChanged();
    },

    toggleRevealed: function (inSender, inEvent) {
        this.setRevealed(!this.revealed);
        // Back to the field, so the keyboard stays where the user was typing.
        this.forceFocus();
        return true;
    },

    revealedChanged: function () {
        // "text", not removing the attribute: the input's other attributes
        // (no autocorrect, no spellcheck, lowercase) stay as PasswordInput set
        // them, so a revealed passphrase is not "corrected" either.
        this.$.input.setAttribute("type", this.revealed ? "text" : "password");
        this.$.revealToggle.setContent(this.revealed ? $L("Hide") : $L("Show"));
    },

    valueChanged: function () {
        this.inherited(arguments);
        if (!this.value && this.revealed) {
            this.setRevealed(false);
        }
    }
});
