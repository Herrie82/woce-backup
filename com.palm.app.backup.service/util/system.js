/* Luna bus and device-information helpers.
 *
 * Ported from com.palm.service.backup/util/system.js, trimmed to what a local
 * backup needs. Gone: getCredentials, getServerUrl, getAccountToken and the
 * keymanager encrypt/decrypt pair — all of those served the dead Palm cloud.
 * Kept: the temp-dir allocation, device profile, and connection check, because
 * the file-cache temp dir is how services hand us their data and the
 * connection check is what a Synergy target will need later.
 */
/*global allocBuffer, Future, PalmCall, logger, isEmpty, platform, require, fileUtil,
  privileged, tolerate, WORK_ROOT, redactSecrets, redactText */

var system = (function () {
    var that = {};

    // Resolved per platform - these were renamed on the OSE bus and nothing
    // aliases the old names. See util/platform.js.
    var SYSTEM_SERVICE_URL     = platform.url("systemservice");
    var CONNECTION_MANAGER_URL = platform.url("connectionmanager");
    var POWER_SERVICE_URL      = platform.url("power");
    var ACTIVITY_MANAGER_URL   = platform.url("activitymanager");
    var FILE_CACHE_ID          = platform.service("filecache");

    // The stock backup service's file cache type, registered on every webOS
    // 3.0.5 device by /etc/palm/filecache_types/backuptempdir. Reused rather
    // than defined: filecache types come from config files installed at build
    // time, and DefineType — despite existing in the binary — is not reachable
    // from the bus a third-party service calls on ("Unknown method DefineType
    // for category /"). This type is a directory type with 2MB/8MB watermarks,
    // which is exactly what it was created for.
    var TEMP_DIR_TYPE = "backuptempdir";

    /**
     * True when the error means the service could not be reached at all, as
     * opposed to the service answering with a failure.
     *
     * This service registers on the public bus, and a service with no file in
     * /usr/share/dbus-1/services cannot be launched from there — which is the
     * case for com.palm.deviceprofile, com.palm.eas, com.palm.service.contacts,
     * com.palm.service.migration and com.palm.messaging.chatthreader.
     */
    var isUnreachable = function (err) {
        var message = (err && err.message) || "";
        return message.indexOf("Service does not exist") !== -1 ||
               message.indexOf("Service not listed in service files") !== -1 ||
               // A whole *category* can be private even when the service is
               // reachable: com.palm.db answers on the public bus but exposes
               // internal/preBackup — the call the entire backup depends on —
               // only on the private one, and reports it as an unknown method.
               message.indexOf("Unknown method") !== -1;
    };

    /**
     * PalmCall.call, but a synchronous throw comes back as a failed future.
     *
     * PalmCall validates the URI before it builds anything, so a malformed one
     * throws where the caller expects a future. tolerate() and nest() both take
     * a future, so the throw escapes into whatever callback made the call and
     * can stall the chain instead of failing it.
     */
    var safeCall = function (url, cmd, args) {
        try {
            return PalmCall.call(url, cmd, args);
        } catch (err) {
            var future = new Future();
            future.exception = err;
            return future;
        }
    };

    /**
     * A Luna call with no root-helper fallback, for calls that carry a secret
     * (the saved passphrase to keymanager, an unlock token to authmanager).
     * palmcall's fallback runs luna-send as root, which puts the arguments on
     * a command line any process can read and sends them under another bus
     * name. Logged redacted; an error's text is scrubbed the same way.
     */
    that.palmcallDirect = function (serviceId, cmd, args) {
        var fullUrl = "palm://" + serviceId + "/" + cmd;
        args = args !== undefined ? args : {};
        logger.log("Calling", fullUrl, "with", redactSecrets(args));
        var future = safeCall("palm://" + serviceId, cmd, args);
        future.then(this, function (f) {
            try {
                var result = f.result;
                f.result = result;
            } catch (err) {
                // Set, not thrown: "Key not found" is keymanager's ordinary
                // answer when nothing is saved, and a throw here has
                // Foundations print a stack trace for it on every backup.
                var scrubbed = redactText(err.message || err);
                var clean = new Error(scrubbed);
                clean.serviceId = serviceId;
                f.exception = clean;
            }
        });
        return future;
    };

    /**
     * Calls a Luna service, tagging any thrown error with the service id so the
     * backup engine can report which service is to blame for a failure. Falls
     * back to the root helper for services the public bus cannot reach.
     */
    that.palmcall = function (serviceId, cmd, args) {
        var url = "palm://" + serviceId;
        var fullUrl = url + "/" + cmd;
        args = args !== undefined ? args : {};

        // Redacted here and not only in the logger: args can carry the
        // backup passphrase and keystore (credentials.js).
        logger.log("Calling", fullUrl, "with", redactSecrets(args));
        var future = safeCall(url, cmd, args);
        future.then(this, function (f) {
            var err;
            try {
                var result = f.result;
                f.result = result;
                return;
            } catch (caught) {
                err = caught;
            }

            if (!isUnreachable(err)) {
                // PalmCall's message interpolates the call's arguments, so a
                // failed keymanager call would carry the passphrase onward -
                // into this log, the restore status and the manifest. Scrub
                // the error itself, not just this line.
                var scrubbed = redactText(err.message || err);
                try {
                    err.message = scrubbed;
                } catch (readOnly) {
                    err = new Error(scrubbed);
                }
                logger.error("Call to", fullUrl, "failed:", scrubbed);
                err.serviceId = serviceId;
                throw err;
            }

            // Private-bus service. Retry through the root helper, which runs
            // luna-send as root — and luna-send uses the private bus by
            // default. Without the helper there is nothing more to try.
            logger.log(serviceId, "is not reachable from the public bus, trying the helper");
            var viaHelper = privileged.isAvailable();
            viaHelper.then(this, function (hf) {
                var available = hf.exception ? false : hf.result;
                if (!available) {
                    var unreachable = new Error(serviceId +
                        " is private-bus only and the root helper is not installed");
                    unreachable.serviceId = serviceId;
                    throw unreachable;
                }
                hf.nest(privileged.lunacall(serviceId, cmd, args));
            });
            f.nest(viaHelper);
        });
        return future;
    };

    that.getDeviceProfile = function () {
        var profileService = platform.service("deviceprofile");
        if (profileService === null) {
            // No counterpart on the OSE bus. Callers all tolerate an empty
            // profile; failing fast beats a guaranteed round trip to nothing.
            return failedFuture(new Error("com.palm.deviceprofile does not exist on this platform"));
        }
        var future = that.palmcall(profileService, "getDeviceProfile", {});
        future.then(this, function (f) {
            var result = f.result;
            var deviceInfo = result.deviceInfo || {};
            f.result = deviceInfo;
        });
        return future;
    };

    /**
     * This device's nduId, which manifests are named after.
     *
     * Read from /dev/nduid rather than com.palm.deviceprofile. The jail copies
     * that node in mode 444 (jail_device.conf sets do_nduid for every supported
     * device), whereas com.palm.deviceprofile is private-bus only: it has a
     * role under roles/pub but no service file in /usr/share/dbus-1/services,
     * so a public-bus caller cannot launch it and gets "Service does not
     * exist". Reading the node is both simpler and more reliable.
     */
    /**
     * `nyx-cmd DeviceInfo query nduid`, or null when nyx-cmd is absent or the
     * query is not implemented on this device. Returns a Future when it runs at
     * all, so getNduId can hand it straight back.
     *
     * Not every DeviceInfo query is implemented per platform - serial_number
     * answers "Error: Query not implemented" on a mindphone while nduid answers
     * fine - so the output is validated rather than trusted.
     */
    var nduIdFromNyx = function () {
        var exec = require('child_process').exec;
        var future = new Future();

        exec("nyx-cmd DeviceInfo query nduid", { timeout: 10000 },
            function (error, stdout) {
                if (error) {
                    logger.log("nyx-cmd nduid failed:", error.message);
                    future.result = null;
                    return;
                }
                var value = String(stdout).replace(/[^0-9a-zA-Z]/g, "");
                // "Error: Query not implemented" survives that filter as text,
                // so require it to look like an identifier and not like prose.
                if (!value || /^Error/i.test(String(stdout))) {
                    future.result = null;
                    return;
                }
                future.result = value;
            });

        var wrapped = new Future();
        future.then(this, function (f) {
            var result = f.result;
            if (result) {
                logger.log("nduId from nyx:", result);
            }
            f.result = result;
        });
        wrapped.nest(future);
        return wrapped;
    };

    that.getNduId = function () {
        var fs = require('fs');
        var nduId = null;
        var fd;

        // Read with open/read/close rather than fs.readFile. /dev/nduid is a
        // character device: readFile stats it first, sees a size of 0, and
        // hands back an empty string without ever reading anything.
        try {
            fd = fs.openSync("/dev/nduid", "r");
            var buffer = allocBuffer(128);
            var read = fs.readSync(fd, buffer, 0, 128, null);
            if (read > 0) {
                nduId = buffer.toString("utf8", 0, read).replace(/[^0-9a-zA-Z]/g, "");
            }
        } catch (err) {
            logger.log("Unable to read /dev/nduid:", err.message);
        } finally {
            if (fd !== undefined) {
                try { fs.closeSync(fd); } catch (ignored) {}
            }
        }

        if (nduId) {
            return new Future(nduId);
        }

        // No /dev/nduid. On the OSE bus there is no such node and no
        // com.palm.deviceprofile either, but nyx knows the same identifier -
        // `nyx-cmd DeviceInfo query nduid` returns the device's nduid, distinct
        // per device and stable across reboots. Without this the manifest is
        // named "000001-Unknown" on every LuneOS device, which matters: the
        // manifest directory is <seq>-<nduId> and restoring another device's
        // backup keys off it.
        // Then nyx, then the device profile. Chained rather than tested for
        // truthiness: nduIdFromNyx returns a Future, and a Future is always
        // truthy, so `if (nyx) return nyx` would swallow the profile fallback
        // on every device without nyx-cmd.
        //
        // The profile step stays as it was. Kept out of an fs callback on
        // purpose: `this` is not the system object in there, Foundations
        // asserts its scope is an object, so it threw - and a throw inside an
        // fs callback is outside any future's reach, which took the whole
        // service process down without logging anything.
        logger.warn("No nduId from /dev/nduid, asking nyx");

        var future = nduIdFromNyx();
        future.then(this, function (f) {
            var fromNyx = f.exception ? null : f.result;
            if (fromNyx) {
                f.result = fromNyx;
                return;
            }
            logger.warn("No nduId from nyx either, asking the device profile");
            var profile = tolerate(that.getDeviceProfile(), {});
            profile.then(this, function (pf) {
                var result = pf.result;
                pf.result = (result && result.nduId) || null;
            });
            f.nest(profile);
        });
        return future;
    };

    that.getDeviceName = function () {
        var future = safeCall(SYSTEM_SERVICE_URL, "getPreferences", { keys: ["deviceName"] });
        future.then(this, function (f) {
            var result = f.result;
            var deviceName = result.deviceName;
            f.result = (deviceName === undefined || deviceName === null) ? "" : deviceName;
        });
        return future;
    };

    /**
     * Battery level and active connections, recorded in the manifest for
     * troubleshooting. Never fatal: a missing reading must not fail a backup.
     */
    that.getDeviceStatus = function () {
        var status = {};
        // No leading slash: the method already carries its category, and
        // "palm://com.palm.power" + "/com/palm/..." parses to "//com/palm/power"
        // which PalmCall rejects. This is the form the stock service used.
        var future = safeCall(POWER_SERVICE_URL, "com/palm/power/batteryStatusQuery", {});
        future.then(this, function (f) {
            if (f.exception) {
                status.battery = null;
            } else {
                var result = f.result;
                status.battery = result.percent_ui !== undefined ? result.percent_ui : result.percent;
            }
            return safeCall(CONNECTION_MANAGER_URL, "getstatus", {});
        });
        future.then(this, function (f) {
            status.connections = {};
            if (f.exception) {
                // Reading .exception marks it handled; a missing connection
                // list is not worth failing a backup over.
                logger.log("No connection status available");
            } else {
                var result = f.result;
                for (var name in result) {
                    if (result.hasOwnProperty(name)) {
                        var connection = result[name];
                        if (connection && "connected" === connection.state) {
                            status.connections[name] = { ipAddress: connection.ipAddress };
                        }
                    }
                }
            }
            f.result = status;
        });
        return future;
    };

    /**
     * True if any interface is connected. Only meaningful for network targets;
     * a local backup never consults it.
     */
    that.isInternetConnectionAvailable = function () {
        var future = safeCall(CONNECTION_MANAGER_URL, "getstatus", {});
        future.then(this, function (f) {
            if (f.exception) {
                f.result = false;
                return;
            }
            var result = f.result;
            var connected = false;
            for (var name in result) {
                if (result.hasOwnProperty(name)) {
                    var connection = result[name];
                    if (connection && "connected" === connection.state) {
                        connected = true;
                    }
                }
            }
            f.result = connected;
        });
        return future;
    };

    /**
     * Allocates a temp directory from the file cache and returns its path.
     *
     * This is the mechanism that makes a jailed backup possible at all: the
     * file cache lives on /var/file-cache, which is mounted rw inside the
     * triton jail and is also writable by the system services we ask for data.
     * It is the one piece of shared ground between us and them.
     *
     * The subscription must stay open for the directory to survive, so the
     * caller keeps the returned future and cancels it when finished.
     */
    that.getTempDir = function (size) {
        var future = that.palmcall(FILE_CACHE_ID, "InsertCacheObject", {
            typeName: TEMP_DIR_TYPE,
            fileName: "tmp",
            size: size,
            subscribe: true
        });
        future.then(this, function (f) {
            if (f.exception) {
                // Fall back to a directory of our own under /media/internal.
                //
                // It works for the same reason the file cache does: both sides
                // of a preBackup call have to be able to write to the temp dir,
                // and /media/internal is a FAT volume with no ownership, so
                // every service can. It is second choice only because the file
                // cache manages quota and cleanup for us.
                logger.warn("File cache unavailable (" + f.exception.message +
                    "), using a local temp directory");
                f.nest(fallbackTempDir());
            } else {
                var result = f.result;
                f.result = result.pathName + "/";
            }
        });
        return future;
    };

    /**
     * A temp directory under our own working area, used when the file cache
     * cannot be reached.
     */
    var fallbackTempDir = function () {
        var dir = WORK_ROOT + "tmp/";
        var future = fileUtil.rmFiles(dir);
        future.then(this, function (f) {
            if (f.exception) {
                logger.log("No previous temp directory to clear");
            }
            f.nest(fileUtil.mkdirs(dir));
        });
        future.then(this, function (f) {
            var result = f.result;
            f.result = dir;
        });
        return future;
    };

    /**
     * True for paths on a read-only partition. Backing them up is pointless and
     * restoring over them fails, so both directions skip these.
     */
    that.isReadOnlyPartition = function (filePath) {
        return filePath.startsWith("/usr/");
    };

    // The service or application that called us.
    that.getStartedBy = function (message) {
        var serviceName = message.senderServiceName();
        if (serviceName && !serviceName.startsWith("com.palm.luna-")) {
            return serviceName;
        }
        var ret = message.applicationID().trim();
        var i = ret.indexOf(" ");
        return i > -1 ? ret.substr(0, i) : ret;
    };

    // The battery floor of the stock ScheduledBackup activity.
    that.SCHEDULED_MIN_BATTERY = 25;

    /**
     * The daily backup activity. Mirrors the stock
     * com.palm.service.backup.scheduled activity, under our own name.
     * `requirements` and the callback params differ by platform; see
     * createScheduledActivity.
     */
    var scheduledActivity = function (requirements, params) {
        var activity = {
            name: "com.palm.app.backup.service.scheduled",
            description: "Daily woce-backup",
            // Mirrors the stock ScheduledBackup activity. `foreground` is
            // omitted rather than set false: the Activity Manager rejects the
            // whole spec with "If present, 'foreground' should be specified as
            // 'true'". `explicit` is omitted too — an explicit activity must be
            // completed by hand, which a scheduled callback should not require.
            type: {
                background: true,
                persist: true,
                power: true
            },
            // interval only. Adding a start time gets "Unless precise time is
            // specified, time intervals may not specify a start or end time" —
            // the stock ScheduledBackup activity carried the same bare interval.
            schedule: {
                interval: "24h"
            },
            callback: {
                method: "palm://com.palm.app.backup.service/scheduledBackup",
                params: params
            }
        };
        if (requirements) {
            activity.requirements = requirements;
        }
        return {
            activity: activity,
            start: true,
            replace: true
        };
    };

    /**
     * Creates (or replaces) the daily backup activity.
     *
     * Legacy webOS gets the stock spec, whose Activity Manager holds the run
     * until the battery is at SCHEDULED_MIN_BATTERY percent. LuneOS's Activity
     * Manager has no battery requirement - only bootup, internet and wifi, each
     * taking only `true` - and refuses the stock spec outright ("If 'battery'
     * requirement is specified, the only legal value is 'true'"), which left
     * the daily backup unscheduled. There it gets our own spec instead: no
     * requirement, and checkBattery in the callback params so the scheduled
     * run applies the floor itself (scheduledBackupAllowed).
     */
    that.createScheduledActivity = function () {
        var spec = platform.isModernBus()
            ? scheduledActivity(null, { scheduled: true, checkBattery: true })
            : scheduledActivity({ battery: that.SCHEDULED_MIN_BATTERY }, { scheduled: true });
        return that.palmcall(platform.service("activitymanager"), "create", spec);
    };

    /**
     * Whether a scheduled backup may run now: on charger power, or with the
     * battery at SCHEDULED_MIN_BATTERY percent or more - what the legacy
     * Activity Manager enforces through the activity's battery requirement.
     * A reading that cannot be had does not hold the backup up.
     */
    that.scheduledBackupAllowed = function () {
        var future = safeCall(POWER_SERVICE_URL, "com/palm/power/batteryStatusQuery", {});
        future.then(this, function (f) {
            var level = null;
            if (!f.exception) {
                var result = f.result;
                level = result.percent_ui !== undefined ? result.percent_ui : result.percent;
            }
            if (typeof level !== "number" || level >= that.SCHEDULED_MIN_BATTERY) {
                f.result = true;
                return;
            }
            f.nest(safeCall(POWER_SERVICE_URL, "com/palm/power/chargerStatusQuery", {}));
        });
        future.then(this, function (f) {
            if (f.exception) {
                f.result = false;
                return;
            }
            var result = f.result;
            f.result = result === true || result.connected === true;
        });
        return future;
    };

    /**
     * Cancels the daily backup activity. Missing activity is not an error —
     * opting out twice must not fail.
     */
    that.cancelScheduledActivity = function () {
        var future = that.palmcall(platform.service("activitymanager"), "cancel", {
            activityName: "com.palm.app.backup.service.scheduled"
        });
        future.then(this, function (f) {
            if (f.exception) {
                logger.log("No scheduled activity to cancel");
            }
            f.result = {};
        });
        return future;
    };

    return that;
}());
