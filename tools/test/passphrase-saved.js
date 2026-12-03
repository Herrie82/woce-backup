/* The backup passphrase, saved on the device: set, change, forget, show, and
 * used by backups and restores that were not given one.
 *
 * keymanager and luna-authmanager are stood in for here, answering
 * asynchronously as the bus does. The authmanager fake keeps the rules the
 * real one is tested for (luna-authmanager tests/unit/test_token.cpp): a
 * token is good once, for the bus name that won it.
 *
 * Called from run-tests.js after everything else: it rebuilds the sandbox.
 */

var fs   = require('fs');
var path = require('path');
var vm   = require('vm');

module.exports = async function (t) {
    var harness = t.harness;
    var check = t.check;
    var ROOT = t.ROOT;

    var SERVICE_ID = "com.palm.backup.credentials";
    var manifestsDir = path.join(ROOT, "backups", "manifests");
    var APP = { service: "com.palm.app.backup", app: "com.palm.app.backup" };
    var WAM_APP = { service: "com.palm.app.backup-1001", app: "com.palm.app.backup" };
    var OTHER = { service: "com.example.nosy", app: "com.example.nosy" };

    var store = {};           // keymanager's namespace for our service
    var storeCalls = [];
    var exports = [];
    var imports = [];
    var importFails = false;
    var tokens = {};          // token -> owner, good once
    var consumed = [];

    var buildServices = function () {
        var services = t.buildServices();
        services["com.palm.deviceprofile"] = {
            getDeviceProfile: function () {
                return { returnValue: true, deviceInfo: {
                    nduId: "pp1", deviceId: "device-pp1", softwareVersion: "3.0.5",
                    hardwareType: "topaz", deviceModel: "TouchPad" } };
            }
        };
        services["com.palm.keymanager"] = {
            store: function (args) {
                storeCalls.push(JSON.parse(JSON.stringify(args)));
                if (store[args.keyname]) {
                    throw new Error("Key already exists.");
                }
                store[args.keyname] = { keydata: args.keydata, nohide: args.nohide,
                                        noexport: args.noexport, type: args.type };
                return { returnValue: true };
            },
            fetchKey: function (args) {
                var key = store[args.keyname];
                if (!key) {
                    throw new Error("Key not found.");
                }
                return { returnValue: true, keyname: args.keyname, type: key.type,
                         keydata: key.nohide ? key.keydata : undefined };
            },
            remove: function (args) {
                if (!store[args.keyname]) {
                    throw new Error("Key not found.");
                }
                delete store[args.keyname];
                return { returnValue: true };
            },
            exportKeystore: function (args) {
                exports.push(args.passphrase);
                return { returnValue: true, count: 1, unreadable: [],
                         keystore: { version: 1, data: "ciphertext-" + exports.length } };
            },
            importKeystore: function (args) {
                imports.push(args.passphrase);
                if (importFails) {
                    throw new Error("Could not decrypt the export - wrong passphrase, or the export is damaged.");
                }
                return { returnValue: true, imported: 1, skipped: 0, failed: [] };
            }
        };
        services["com.webos.service.auth"] = {
            consumeUnlockToken: function (args) {
                consumed.push(JSON.parse(JSON.stringify(args)));
                var owner = tokens[args.token];
                delete tokens[args.token];
                return { returnValue: true,
                         valid: owner !== undefined && owner === args.requester && args.purpose === "reveal" };
            }
        };
        return services;
    };

    var lines = [];
    t.buildSandbox();
    var ctx = harness.loadService({
        root: ROOT, services: buildServices(),
        console: { log: function (l) { lines.push(String(l)); },
                   error: function (l) { lines.push(String(l)); },
                   warn: function (l) { lines.push(String(l)); } }
    });
    vm.runInContext("privileged.setAvailableForTesting(false);", ctx);
    vm.runInContext("platform.setModernBusForTesting(true);", ctx);
    vm.runInContext("prefs.set({ userEnabled: true, userData: { passwords: true } });", ctx);

    var call = function (assistant, args, sender) {
        return new Promise(function (resolve) {
            var future = harness.runAssistant(ctx, assistant, args || {}, [], sender);
            // As the app would see it: the device's controller forces
            // returnValue true on any result, so an error has to fail the
            // future to reach the caller as one.
            future.settle(function (err, result) {
                resolve({ error: err, result: harness.wireReply(err, result) });
            });
        });
    };
    var newestManifest = function () {
        var names = fs.readdirSync(manifestsDir).filter(function (n) { return /^\d{6}-/.test(n); });
        names.sort();
        return names[names.length - 1];
    };
    var credSection = function (name) {
        var m = JSON.parse(fs.readFileSync(path.join(manifestsDir, name), "utf8"));
        return (m.services || []).filter(function (s) { return s.service === SERVICE_ID; })[0];
    };
    var backupRun = async function (args) {
        var r = await call("BackupAssistant", args, APP);
        var name = newestManifest();
        return { error: r.error, result: r.result, name: name, section: credSection(name) };
    };

    /* ---------------------------------------------------------- who asks */
    t.section("Saved passphrase: only the Backup app may touch it");

    var nosy = await call("GetPassphraseInfoAssistant", {}, OTHER);
    check("another app is refused getPassphraseInfo",
        nosy.result && nosy.result.returnValue === false && nosy.result.errorCode === "NOT_ALLOWED",
        JSON.stringify(nosy));
    var nosySet = await call("SetPassphraseAssistant", { passphrase: "theirs" }, OTHER);
    check("...and setPassphrase, which stores nothing",
        nosySet.result && nosySet.result.returnValue === false && storeCalls.length === 0,
        JSON.stringify([nosySet, storeCalls.length]));
    var lookalike = await call("GetPassphraseInfoAssistant", {},
        { service: "com.palm.app.backup.evil", app: "com.palm.app.backup.evil" });
    check("...and a name that only starts like ours",
        lookalike.result && lookalike.result.returnValue === false, JSON.stringify(lookalike));
    var legacy = await call("GetPassphraseInfoAssistant", {},
        { service: "com.palm.luna-1234", app: "com.palm.app.backup 1234" });
    check("the app as legacy webOS presents it (luna client, app id with a pid) is let in",
        legacy.result && legacy.result.returnValue === true, JSON.stringify(legacy));

    var info0 = await call("GetPassphraseInfoAssistant", {}, APP);
    check("nothing saved at first",
        info0.result && info0.result.returnValue === true && info0.result.saved === false &&
            info0.result.canReveal === false && info0.result.passphraseId === null,
        JSON.stringify(info0));

    /* -------------------------------------------------------------- set */
    t.section("Saved passphrase: set, change, forget");

    var set1 = await call("SetPassphraseAssistant", { passphrase: "pw-saved-1" }, WAM_APP);
    var stored = store.backupPassphrase || {};
    check("setPassphrase stores it in keymanager",
        set1.result && set1.result.returnValue === true && set1.result.saved === true &&
            stored.keydata === "pw-saved-1",
        JSON.stringify([set1, stored]));
    check("...as an ASCIIBLOB keymanager hands back (nohide) and never exports (noexport)",
        stored.type === "ASCIIBLOB" && stored.nohide === true && stored.noexport === true,
        JSON.stringify(stored));
    check("...and does not echo the passphrase", JSON.stringify(set1.result).indexOf("pw-saved-1") === -1);
    var id1 = set1.result && set1.result.passphraseId;
    check("...giving it a random 32-hex-digit id", /^[0-9a-f]{32}$/.test(id1 || ""), id1);

    var info1 = await call("GetPassphraseInfoAssistant", {}, APP);
    check("getPassphraseInfo says saved, since when, its id, and that it can be shown",
        info1.result && info1.result.saved === true && info1.result.passphraseId === id1 &&
            typeof info1.result.savedAt === "string" && info1.result.canReveal === true &&
            JSON.stringify(info1.result).indexOf("pw-saved-1") === -1,
        JSON.stringify(info1));

    var noCurrent = await call("SetPassphraseAssistant", { passphrase: "pw-intruder" }, APP);
    check("replacing a saved passphrase without the current one is refused",
        noCurrent.result && noCurrent.result.returnValue === false && noCurrent.result.errorCode === "WRONG_PASSPHRASE" &&
            store.backupPassphrase.keydata === "pw-saved-1",
        JSON.stringify(noCurrent));
    var wrongCurrent = await call("SetPassphraseAssistant",
        { passphrase: "pw-intruder", currentPassphrase: "pw-saved-" }, APP);
    check("...and with a wrong one (a prefix of it, here)",
        wrongCurrent.result && wrongCurrent.result.returnValue === false && wrongCurrent.result.errorCode === "WRONG_PASSPHRASE" &&
            store.backupPassphrase.keydata === "pw-saved-1",
        JSON.stringify(wrongCurrent));
    var set2 = await call("SetPassphraseAssistant",
        { passphrase: "pw-saved-2", currentPassphrase: "pw-saved-1" }, APP);
    var id2 = set2.result && set2.result.passphraseId;
    check("with the current one it is replaced, under a new id",
        set2.result && set2.result.returnValue === true && set2.result.replaced === true &&
            store.backupPassphrase.keydata === "pw-saved-2" && id2 && id2 !== id1,
        JSON.stringify([set2, id1]));
    var empty = await call("SetPassphraseAssistant", { passphrase: "", currentPassphrase: "pw-saved-2" }, APP);
    check("an empty passphrase is not saved",
        empty.result && empty.result.returnValue === false && store.backupPassphrase.keydata === "pw-saved-2",
        JSON.stringify(empty));

    /* ----------------------------------------------------------- reveal */
    t.section("Saved passphrase: shown for the screen lock passcode alone");

    tokens["tok-other"] = OTHER.service;
    var r0 = await call("RevealPassphraseAssistant", { token: "tok-other" }, OTHER);
    check("another app is refused, and its token is not even presented",
        r0.result && r0.result.returnValue === false && r0.result.errorCode === "NOT_ALLOWED" &&
            consumed.length === 0 && tokens["tok-other"] !== undefined,
        JSON.stringify([r0, consumed]));

    var r1 = await call("RevealPassphraseAssistant", {}, WAM_APP);
    check("without a token: refused, nothing presented",
        r1.result && r1.result.returnValue === false && r1.result.errorCode === "BAD_ARGUMENT" && consumed.length === 0, JSON.stringify(r1));

    var r2 = await call("RevealPassphraseAssistant", { token: "tok-made-up" }, WAM_APP);
    check("a token authmanager does not vouch for shows nothing",
        r2.result && r2.result.returnValue === false && r2.result.errorCode === "NOT_CONFIRMED" &&
            JSON.stringify(r2.result).indexOf("pw-saved-2") === -1,
        JSON.stringify(r2));

    tokens["tok-good"] = WAM_APP.service;
    consumed = [];
    var r3 = await call("RevealPassphraseAssistant", { token: "tok-good" }, WAM_APP);
    check("a good token shows the saved passphrase",
        r3.result && r3.result.returnValue === true && r3.result.passphrase === "pw-saved-2",
        JSON.stringify(r3));
    check("...spent with purpose reveal, for the exact bus name that asked",
        consumed.length === 1 && consumed[0].purpose === "reveal" &&
            consumed[0].requester === WAM_APP.service && consumed[0].token === "tok-good",
        JSON.stringify(consumed));
    var r4 = await call("RevealPassphraseAssistant", { token: "tok-good" }, WAM_APP);
    check("...once", r4.result && r4.result.returnValue === false && r4.result.errorCode === "NOT_CONFIRMED", JSON.stringify(r4));

    // Won by the Backup app in one window, presented from another name.
    tokens["tok-bound"] = WAM_APP.service;
    var r5 = await call("RevealPassphraseAssistant", { token: "tok-bound" },
        { service: "com.palm.app.backup-2002", app: "com.palm.app.backup" });
    check("a token is good for the bus name that won it alone",
        r5.result && r5.result.returnValue === false && r5.result.errorCode === "NOT_CONFIRMED", JSON.stringify(r5));

    // authmanager straight to keymanager, never through the root helper.
    var busLog = ctx.__busLog;
    var viaHelper = busLog.filter(function (e) {
        return /woce|privileged|lunacall/.test(e.service + "/" + e.method);
    });
    check("the token and the passphrase never went through the root helper",
        viaHelper.length === 0, JSON.stringify(viaHelper.slice(0, 2)));

    vm.runInContext("platform.setModernBusForTesting(false);", ctx);
    tokens["tok-legacy"] = WAM_APP.service;
    consumed = [];
    var r6 = await call("RevealPassphraseAssistant", { token: "tok-legacy" }, WAM_APP);
    var info6 = await call("GetPassphraseInfoAssistant", {}, APP);
    check("on legacy webOS, with no authmanager, nothing is shown and canReveal is false",
        r6.result && r6.result.returnValue === false && r6.result.errorCode === "UNSUPPORTED" && consumed.length === 0 &&
            info6.result && info6.result.canReveal === false && info6.result.saved === true,
        JSON.stringify([r6, info6]));
    // Backups and restores below on legacy webOS: the device id comes from
    // com.palm.deviceprofile there, which the carry-forward needs.

    /* ----------------------------------------------------------- backup */
    t.section("Saved passphrase: what a backup runs with");

    var b1 = await backupRun({ full: true });
    check("a backup given no passphrase exports under the saved one",
        !b1.error && exports.length === 1 && exports[0] === "pw-saved-2" &&
            b1.section && b1.section.files.length === 1 && b1.section.carriedFrom === undefined,
        JSON.stringify([b1.error && b1.error.message, exports, b1.section]));
    check("...and records the saved passphrase's id in the manifest section",
        b1.section && b1.section.passphraseId === id2, JSON.stringify(b1.section));
    check("...and nothing of the passphrase itself",
        fs.readFileSync(path.join(manifestsDir, b1.name), "utf8").indexOf("pw-saved-2") === -1);

    var sched = await call("ScheduledBackupAssistant", {}, { service: "com.webos.service.activitymanager",
                                                              app: "" });
    var schedSection = credSection(newestManifest());
    check("so does the scheduled backup, which has nobody to ask: a fresh export, not a carried one",
        exports.length === 2 && exports[1] === "pw-saved-2" && schedSection &&
            schedSection.carriedFrom === undefined && schedSection.passphraseId === id2,
        JSON.stringify([sched.error && sched.error.message, exports, schedSection]));

    var b2 = await backupRun({ skipPassphrase: true });
    check("Skip means no export, even with one saved: the last one is carried",
        exports.length === 2 && b2.section && typeof b2.section.carriedFrom === "string",
        JSON.stringify([exports, b2.section]));
    check("...and a carried section keeps the id it was made under",
        b2.section && b2.section.passphraseId === id2, JSON.stringify(b2.section));

    var b3 = await backupRun({ passphrase: "pw-one-off", remember: true });
    check("a typed passphrase other than the saved one is used for that run",
        exports.length === 3 && exports[2] === "pw-one-off", JSON.stringify(exports));
    check("...without an id, and without replacing the saved one even when asked to remember",
        b3.section && b3.section.passphraseId === undefined && store.backupPassphrase.keydata === "pw-saved-2",
        JSON.stringify([b3.section, store.backupPassphrase]));

    var b4 = await backupRun({ passphrase: "pw-saved-2" });
    check("typing the saved one keeps its id",
        b4.section && b4.section.passphraseId === id2, JSON.stringify(b4.section));

    var listed = await call("ListBackupsAssistant", {}, APP);
    var entries = (listed.result && listed.result.backups) || [];
    var withId = entries.filter(function (e) { return e.credentialsPassphraseId === id2; });
    var noId = entries.filter(function (e) {
        return e.hasCredentials && e.credentialsPassphraseId === null;
    });
    check("listBackups names each backup's passphrase id, null for a one-off one",
        withId.length >= 3 && noId.length === 1, JSON.stringify(entries.map(function (e) {
            return [e.manifestName, e.hasCredentials, e.credentialsPassphraseId];
        })));

    // Two startBackups at once: the second must not start a run of its own
    // while the first is still reading the saved passphrase and prefs.
    var exportsBeforePair = exports.length;
    var pair = await Promise.all([
        call("BackupAssistant", { passphrase: "pw-saved-2" }, APP),
        call("BackupAssistant", { skipPassphrase: true }, APP)
    ]);
    check("a second startBackup while the first is starting is answered, not run",
        pair[1].result && pair[1].result.returnValue === true &&
            (pair[1].result.STATUS === "Preparing" || pair[1].result.STATUS === "InProgress") &&
            pair[0].result && pair[0].result.STATUS === "Complete",
        JSON.stringify([pair[0].result && pair[0].result.STATUS, pair[1].result]));
    check("...and the first exports under its own passphrase, once",
        exports.length === exportsBeforePair + 1 && exports[exports.length - 1] === "pw-saved-2",
        JSON.stringify(exports.slice(exportsBeforePair)));

    /* ---------------------------------------------------------- forget */
    t.section("Saved passphrase: forgetting it");

    var f0 = await call("ForgetPassphraseAssistant", {}, APP);
    check("forgetting takes the current passphrase",
        f0.result && f0.result.returnValue === false && f0.result.errorCode === "WRONG_PASSPHRASE" && store.backupPassphrase !== undefined,
        JSON.stringify(f0));
    var f1 = await call("ForgetPassphraseAssistant", { currentPassphrase: "pw-saved-2" }, APP);
    var infoF = await call("GetPassphraseInfoAssistant", {}, APP);
    check("with it, keymanager's copy is removed and nothing is saved",
        f1.result && f1.result.returnValue === true && store.backupPassphrase === undefined &&
            infoF.result.saved === false && infoF.result.passphraseId === null &&
            infoF.result.canReveal === false,
        JSON.stringify([f1, infoF]));
    tokens["tok-after"] = APP.service;
    vm.runInContext("platform.setModernBusForTesting(true);", ctx);
    var rF = await call("RevealPassphraseAssistant", { token: "tok-after" }, APP);
    vm.runInContext("platform.setModernBusForTesting(false);", ctx);
    check("and there is nothing to show", rF.result && rF.result.returnValue === false && rF.result.errorCode === "NOT_SAVED",
        JSON.stringify(rF));

    var exportsBefore = exports.length;
    var b5 = await backupRun({});
    check("a backup with nothing saved and none typed carries the last export, as before",
        exports.length === exportsBefore && b5.section && typeof b5.section.carriedFrom === "string",
        JSON.stringify([exports.length, b5.section]));

    var b6 = await backupRun({ passphrase: "pw-remembered", remember: true });
    var id6 = b6.section && b6.section.passphraseId;
    check("remember, with nothing saved: the typed passphrase is saved before the export",
        store.backupPassphrase && store.backupPassphrase.keydata === "pw-remembered" &&
            exports[exports.length - 1] === "pw-remembered" && /^[0-9a-f]{32}$/.test(id6 || ""),
        JSON.stringify([store.backupPassphrase, b6.section]));

    /* ---------------------------------------------------------- restore */
    t.section("Saved passphrase: what a restore runs with");

    var target = b6.name;
    imports = [];
    var rs1 = await call("RestoreAssistant", { manifestName: target }, APP);
    check("a restore given no passphrase imports under the saved one",
        !rs1.error && imports.length === 1 && imports[0] === "pw-remembered",
        JSON.stringify([rs1.error && rs1.error.message, imports]));

    // Forget it, then restore with a typed one and remember: saved only if it
    // opened the export.
    await call("ForgetPassphraseAssistant", { currentPassphrase: "pw-remembered" }, APP);
    importFails = true;
    imports = [];
    var rs2 = await call("RestoreAssistant",
        { manifestName: target, passphrase: "pw-typo", remember: true }, APP);
    check("a typed passphrase that does not open the export is not remembered",
        imports.length === 1 && store.backupPassphrase === undefined &&
            rs2.result && typeof rs2.result.credentialsError === "string" && !rs2.result.passphraseSaved,
        JSON.stringify([rs2.result && rs2.result.credentialsError, store.backupPassphrase]));
    importFails = false;
    var rs3 = await call("RestoreAssistant",
        { manifestName: target, passphrase: "pw-remembered", remember: true }, APP);
    check("one that does is remembered, and the result says so",
        store.backupPassphrase && store.backupPassphrase.keydata === "pw-remembered" &&
            rs3.result && rs3.result.passphraseSaved === true,
        JSON.stringify([rs3.result && rs3.result.STATUS, store.backupPassphrase]));
    imports = [];
    var rs4 = await call("RestoreAssistant", { manifestName: target, skipPassphrase: true }, APP);
    check("Skip at restore imports nothing, even with one saved",
        !rs4.error && imports.length === 0, JSON.stringify(imports));

    /* -------------------------------------------------------- ACG files */
    t.section("Saved passphrase: who may call what, on LuneOS");

    var REPO = path.join(__dirname, "..", "..");
    var json = function (rel) { return JSON.parse(fs.readFileSync(path.join(REPO, rel), "utf8")); };
    var api = json("files/sysbus/com.palm.app.backup.service.api.json");
    var groups = json("files/sysbus/com.palm.app.backup.service.groups.json");
    var appPerm = json("files/sysbus/com.palm.app.backup.app.perm.json");
    var svcPerm = json("files/sysbus/com.palm.app.backup.service.perm.json");
    var services = json("com.palm.app.backup.service/services.json").services[0].commands
        .map(function (c) { return c.name; });
    var methods = ["getPassphraseInfo", "setPassphrase", "forgetPassphrase", "revealPassphrase"];
    var passGroup = api["backup-service.passphrase"] || [];
    check("the four methods are services, in a group of their own and in no other",
        methods.every(function (m) {
            var uri = "com.palm.app.backup.service/" + m;
            return services.indexOf(m) !== -1 && passGroup.indexOf(uri) !== -1 &&
                (api["backup-service.operation"] || []).indexOf(uri) === -1;
        }) && passGroup.length === methods.length,
        JSON.stringify(passGroup));
    check("...which is oem: not for any app a user installs",
        JSON.stringify(groups["backup-service.passphrase"]) === '["oem"]',
        JSON.stringify(groups["backup-service.passphrase"]));
    check("the Backup app holds it, and auth.verify and auth.query for the screen lock, under both its names",
        Object.keys(appPerm).length === 2 && Object.keys(appPerm).every(function (name) {
            return ["backup-service.passphrase", "auth.verify", "auth.query"].every(function (g) {
                return appPerm[name].indexOf(g) !== -1;
            }) && appPerm[name].indexOf("auth.passcode") === -1 && appPerm[name].indexOf("auth.unlocktoken") === -1;
        }),
        JSON.stringify(appPerm));
    var svc = svcPerm["com.palm.app.backup.service"] || [];
    check("the service holds auth.unlocktoken and keymanager's operation group, not auth.passcode",
        svc.indexOf("auth.unlocktoken") !== -1 && svc.indexOf("keymanager-service.operation") !== -1 &&
            svc.indexOf("auth.passcode") === -1,
        JSON.stringify(svc));

    /* ------------------------------------------------------------- logs */
    var logged = lines.join("\n");
    var leaks = ["pw-saved-1", "pw-saved-2", "pw-one-off", "pw-remembered", "pw-typo", "tok-good"]
        .filter(function (secret) { return logged.indexOf(secret) !== -1; });
    check("no passphrase and no token reached the log", leaks.length === 0,
        leaks.join(",") + ": " + (logged.split("\n").filter(function (l) {
            return leaks.some(function (s) { return l.indexOf(s) !== -1; });
        })[0] || ""));
    check("...which did record the keymanager calls, redacted",
        /Calling palm:\/\/com.palm.keymanager\/store/.test(logged), logged.slice(0, 300));
};
