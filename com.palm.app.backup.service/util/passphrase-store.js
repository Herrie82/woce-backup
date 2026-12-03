/* The backup passphrase, remembered on this device.
 *
 * Until now the passphrase that encrypts the saved-passwords export lived
 * for one run and was gone (credentials.js), so there was nothing to show
 * and nothing to change, and the scheduled backup - which has nobody to ask -
 * could only carry an ever older export forward. It is now kept, if the user
 * says so, where every other secret on the device is kept: in
 * com.palm.keymanager, encrypted under the device's master key, in a
 * namespace only this service can read.
 *
 * Stored as an ASCIIBLOB with
 *   nohide    so fetchKey returns it (keymanager withholds any other key);
 *   noexport  so exportKeystore leaves it out: the passphrase must never end
 *             up inside the export it encrypts, in a backup on USB storage.
 *
 * Next to it, in prefs, only what is not secret: a random passphraseId and
 * when it was saved. Each export made under the saved passphrase carries the
 * id in its manifest section, so a restore can tell "this backup uses the
 * passphrase this device remembers" from "it was made under another one"
 * without anything that would help guess either.
 *
 * Showing it is handlers/passphrase.js's business: the screen lock passcode,
 * checked by luna-authmanager, not by this service or the app.
 */
/*global Future, logger, platform, prefs, require, system, failedFuture */

var passphraseStore = (function () {
    var that = {};

    var KEYNAME = "backupPassphrase";
    that.KEYNAME = KEYNAME;

    // Direct, never through the root helper: store carries the passphrase,
    // and the helper would put it on luna-send's command line.
    var keymanager = function (method, params) {
        return system.palmcallDirect(platform.service("keymanager"), method, params);
    };

    // 128 random bits as hex. /dev/urandom rather than crypto.randomBytes,
    // which node 0.2 does not have. An id, not a key: Math.random is an
    // acceptable last resort if the device will not give us the bytes.
    var newId = function () {
        var fs = require("fs");
        var hex = "";
        var fd = null;
        try {
            fd = fs.openSync("/dev/urandom", "r");
            var buf = typeof allocBuffer === "function" ? allocBuffer(16) : new Buffer(16);
            var got = fs.readSync(fd, buf, 0, 16, null);
            if (got === 16) {
                for (var i = 0; i < 16; i++) {
                    hex += (buf[i] < 16 ? "0" : "") + buf[i].toString(16);
                }
            }
        } catch (err) {
            hex = "";
        } finally {
            if (fd !== null) {
                try { fs.closeSync(fd); } catch (ignore) {}
            }
        }
        while (hex.length < 32) {
            hex += Math.floor(Math.random() * 16).toString(16);
        }
        return hex;
    };

    /* Equal strings, compared in time that depends on the length alone. */
    that.equals = function (a, b) {
        if (typeof a !== "string" || typeof b !== "string") {
            return false;
        }
        var diff = a.length ^ b.length;
        var n = Math.max(a.length, b.length);
        for (var i = 0; i < n; i++) {
            diff |= (a.charCodeAt(i % (a.length || 1)) || 0) ^ (b.charCodeAt(i % (b.length || 1)) || 0);
        }
        return diff === 0;
    };

    /**
     * The saved passphrase, or null when there is none. Never throws: a
     * keymanager that will not answer is the same as nothing saved to every
     * caller, which then asks or skips as it always did.
     */
    that.load = function () {
        var future = new Future();
        var call = keymanager("fetchKey", { keyname: KEYNAME });
        call.then(this, function (f) {
            var value = null;
            try {
                var result = f.result;
                if (result && typeof result.keydata === "string" && result.keydata.length > 0) {
                    value = result.keydata;
                }
            } catch (err) {
                // "Key not found" is the usual answer: nothing saved. Not
                // logged with its text - see credentials.redact.
                value = null;
            }
            f.result = value;
        });
        future.nest(call);
        return future;
    };

    /**
     * What the UI may know: whether one is saved, since when, and its id.
     * Never the passphrase.
     */
    that.info = function () {
        var out = new Future();
        var savedFuture = that.load();
        savedFuture.then(this, function (f) {
            var saved = f.result !== null;
            var p = prefs.get();
            p.then(this, function (pf) {
                var stored = pf.result || {};
                pf.result = {
                    saved:        saved,
                    passphraseId: saved ? (stored.passphraseId || null) : null,
                    savedAt:      saved ? (stored.passphraseSavedAt || null) : null
                };
            });
            f.nest(p);
        });
        out.nest(savedFuture);
        return out;
    };

    /**
     * Save value as the passphrase, in place of any earlier one, and give it a
     * new id. keymanager has no update: an existing key is removed first.
     */
    that.save = function (value) {
        if (typeof value !== "string" || value.length === 0) {
            return failedFuture(new Error("A passphrase is required"));
        }
        var id = newId();
        var future = new Future();
        var removed = keymanager("remove", { keyname: KEYNAME });
        removed.then(this, function (f) {
            try {
                var ignored = f.result;
            } catch (notThere) {
                // Nothing saved yet: the usual case.
            }
            f.nest(keymanager("store", {
                keyname: KEYNAME,
                keydata: value,
                type:    "ASCIIBLOB",
                nohide:  true,
                noexport: true
            }));
        });
        removed.then(this, function (f) {
            var stored = f.result;
            f.nest(prefs.set({ passphraseId: id, passphraseSavedAt: new Date().toUTCString() }));
        });
        removed.then(this, function (f) {
            var ignored = f.result;
            logger.log("Backup passphrase saved on this device, id", id);
            f.result = { saved: true, passphraseId: id };
        });
        future.nest(removed);
        return future;
    };

    /**
     * The passphrase a backup or restore runs with, and the saved one's id
     * when it is that one: {passphrase, passphraseId}, both null for none.
     *
     *   args.passphrase      typed for this run: used as given. With
     *                        args.remember, and nothing saved yet, it is
     *                        saved first (a backup) - a restore saves it only
     *                        once it has opened the export, see rememberAfter.
     *   args.skipPassphrase  the user chose Skip: none, saved or not.
     *   neither              the saved one, if there is one. This is what
     *                        gives the scheduled backup a fresh export.
     *
     * Never fails: a keymanager that will not answer leaves the run where it
     * was before any of this existed, without a passphrase.
     */
    that.forRun = function (args, saveNow) {
        var typed = (args && typeof args.passphrase === "string" && args.passphrase.length > 0)
            ? args.passphrase : null;
        var future = new Future();
        var none = { passphrase: null, passphraseId: null };

        if (!typed && args && args.skipPassphrase === true) {
            future.result = none;
            return future;
        }

        var saved = that.load();
        saved.then(this, function (f) {
            var current = f.result;
            var p = prefs.get();
            p.then(this, function (pf) {
                var id = (pf.result && pf.result.passphraseId) || null;
                if (!typed) {
                    pf.result = current ? { passphrase: current, passphraseId: id } : none;
                    return;
                }
                if (current !== null) {
                    // Typed, and one is saved: the same one keeps its id. A
                    // different one is used for this run alone; replacing the
                    // saved one is Change passphrase's job, behind the old one.
                    pf.result = { passphrase: typed,
                                  passphraseId: that.equals(typed, current) ? id : null };
                    return;
                }
                if (args.remember === true && saveNow === true) {
                    var s = that.save(typed);
                    s.then(this, function (sf) {
                        try {
                            sf.result = { passphrase: typed, passphraseId: sf.result.passphraseId };
                        } catch (err) {
                            logger.warn("Could not save the backup passphrase; using it for this run only");
                            sf.result = { passphrase: typed, passphraseId: null };
                        }
                    });
                    pf.nest(s);
                    return;
                }
                pf.result = { passphrase: typed, passphraseId: null };
            });
            f.nest(p);
        });
        future.nest(saved);
        return future;
    };

    /**
     * After a restore: save the passphrase the user typed, when they asked to
     * remember it, nothing is saved yet, and it has just opened the export -
     * so only a passphrase known to be right is ever kept. Never fails.
     */
    that.rememberAfter = function (args, opened) {
        var typed = (args && typeof args.passphrase === "string" && args.passphrase.length > 0)
            ? args.passphrase : null;
        var future = new Future();
        if (!typed || args.remember !== true || opened !== true) {
            future.result = false;
            return future;
        }
        var saved = that.load();
        saved.then(this, function (f) {
            if (f.result !== null) {
                f.result = false;
                return;
            }
            var s = that.save(typed);
            s.then(this, function (sf) {
                try {
                    var ok = sf.result;
                    sf.result = true;
                } catch (err) {
                    logger.warn("Could not save the backup passphrase after the restore");
                    sf.result = false;
                }
            });
            f.nest(s);
        });
        future.nest(saved);
        return future;
    };

    /** Forget the saved passphrase, if there is one. */
    that.forget = function () {
        var future = new Future();
        var removed = keymanager("remove", { keyname: KEYNAME });
        removed.then(this, function (f) {
            try {
                var ignored = f.result;
            } catch (notThere) {
                // Already gone: forgetting it again is not an error.
            }
            f.nest(prefs.set({ passphraseId: null, passphraseSavedAt: null }));
        });
        removed.then(this, function (f) {
            var ignored = f.result;
            logger.log("Backup passphrase forgotten on this device");
            f.result = { saved: false };
        });
        future.nest(removed);
        return future;
    };

    return that;
}());
