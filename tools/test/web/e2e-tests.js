/*
	End-to-end tests of the app (com.palm.app.backup/index.html, unchanged)
	in headless Chromium, with the webOS runtime and the backup service
	answered by mock/webos-mock.js from fixtures/. Offline and deterministic.

		node tools/test/web/e2e-tests.js [--screenshots]
		TEST_FILTER=480x800 node tools/test/web/e2e-tests.js

	The page loads Enyo from /usr/palm/frameworks/enyo/0.10, as on a
	device. Tests use the copy a device actually runs (the built one; the
	enyo-1.0-ports sources differ from it), cached in test-output/enyo-0.10.
	Fetch it once from any LuneOS device:

		adb -s <serial> pull /usr/palm/frameworks/enyo/0.10 test-output/enyo-0.10

	or point ENYO_0_10 at another copy of that directory.

	fixtures/*.json are the service's real answers, recorded on a TouchPad
	with luna-send; a test changes a copy when it needs another state.

	Every test also fails when the page throws or logs a console.error, or
	calls a luna method the scenario does not answer. Screenshots (with
	--screenshots, and always for a failing test) go to test-output/web/.
*/
var fs = require("fs");
var path = require("path");
var t = require("./lib/harness.js");
var serverLib = require("./lib/server.js");
var browserLib = require("./lib/browser.js");
var checks = require("./passphrase-checks.js");
var assert = t.assert;

var repo = path.join(__dirname, "..", "..", "..");
var out = path.join(repo, "test-output");
var shotsDir = path.join(out, "web");
var wantShots = process.argv.indexOf("--screenshots") >= 0;
var enyoDir = path.resolve(process.env.ENYO_0_10 || path.join(out, "enyo-0.10"));
var mockSource = fs.readFileSync(path.join(__dirname, "mock", "webos-mock.js"), "utf8");
var SERVICE = "luna://com.palm.app.backup.service/";

/*
	Two things WAM gives Enyo 0.10 that Enyo 2 apps, which the shared mock
	was written for, never use:
	- palmGetResource: a synchronous read of an app file.
	- PalmSystem.simulateMouseClick(x, y, down): a native click at a point,
	  which is how a tap focuses an input. Here: focus what is at that point
	  when the press is released.
*/
var enyo1Runtime = "window.palmGetResource = function(inPath) {" +
	"var x = new XMLHttpRequest(); x.open('GET', inPath, false); x.send();" +
	"if (x.status !== 200) { throw new Error('palmGetResource: ' + inPath + ' ' + x.status); }" +
	"return x.responseText; };" +
	"if (window.PalmSystem && !PalmSystem.simulateMouseClick) {" +
	"PalmSystem.simulateMouseClick = function(inX, inY, inDown) {" +
	"var e = document.elementFromPoint(inX, inY); if (!inDown && e && e.focus) { e.focus(); } }; }";

/*
	The screens the app has to fit. The phones' sizes are their CSS
	viewports as WAM gives them; device-tests.js records the real one.
*/
var SCREENS = [
	// Measured by device-tests.js, 2026-11-13:
	{name: "1024x698", width: 1024, height: 698},     // TouchPad (tenderloin), dpr 1
	{name: "450x869", width: 450, height: 869},       // Brax3, screen 720x1612, dpr 1
	{name: "450x380", width: 450, height: 380},       // Q25 720x720 (weather app's device run, 2026-10-14)
	{name: "450x800", width: 450, height: 800},       // Galaxy A3 2015 540x960 (same)
	// Not measured yet: run device-tests.js there and replace these.
	{name: "1440x1440", width: 1440, height: 1440},   // Titan, screen size, not its viewport
	{name: "720x720", width: 720, height: 720},       // Titan Pocket, screen size
	{name: "480x800", width: 480, height: 800},       // MindPhone, screen size
	{name: "320x480", width: 320, height: 480}        // Pre 3 class
];

function fixture(inName) {
	return JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", inName + ".json"), "utf8"));
}

/**
	A device that has backups switched on and the Saved passwords category
	on, which is the default. Tests override pieces of it.
*/
function scenario(inOverrides) {
	var o = inOverrides || {};
	var last = fixture("getLastBackupTime");
	last.optOut = false;
	last.lastbackupTime = 1763024173000;
	var categories = fixture("getUserDataCategories");
	if (o.passwords === false) {
		categories.categories.forEach(function(c) {
			if (c.id === "passwords") {
				c.enabled = false;
			}
		});
	}
	var luna = {
		"luna://com.palm.telluriumservice/subscribeToCommands": {never: true}
	};
	luna[SERVICE + "getBackupStatus"] = {json: fixture("getBackupStatus")};
	luna[SERVICE + "getLastBackupTime"] = {json: last};
	luna[SERVICE + "listTargets"] = {json: fixture("listTargets")};
	luna[SERVICE + "listBackups"] = {json: fixture("listBackups")};
	luna[SERVICE + "getUserDataCategories"] = {json: categories};
	luna[SERVICE + "getRestoreOptions"] = {json: fixture("getRestoreOptions")};
	// Not a recorded answer: the method is new. A device with no passphrase
	// saved unless the test says otherwise.
	luna[SERVICE + "getPassphraseInfo"] = {json: o.saved ? {returnValue: true, saved: true,
		savedAt: "Wed, 02 Dec 2026 09:00:00 GMT", passphraseId: "0123456789abcdef0123456789abcdef",
		canReveal: o.canReveal !== false} :
		{returnValue: true, saved: false, savedAt: null, passphraseId: null, canReveal: false}};
	// Held open, as a running backup's subscription is; the call itself is
	// what these tests look at.
	luna[SERVICE + "startBackup"] = {never: true};
	return {webos: true, luna: luna, storage: {clear: true, set: {}}};
}

var server, browser, page, root;

async function open(inScenario, inScreen) {
	if (page) {
		await page.close();
	}
	var s = inScreen || SCREENS[1];
	page = await browser.newPage({width: s.width, height: s.height,
		initScripts: ["window.__MOCK_CONFIG__ = " + JSON.stringify(inScenario) + ";", mockSource, enyo1Runtime]});
	await page.goto(server.url + "/app/index.html");
	await page.waitFor(checks.app("return !!(app && app.initialLoadComplete);"), 15000);
	return page;
}

function startBackupCalls() {
	return page.eval("__MOCK__.calls.filter(function(c){return c.url==='" + SERVICE + "startBackup';}).map(function(c){return c.params;})");
}

function shot(inName) {
	return page.screenshot(path.join(shotsDir, inName + ".png"));
}

SCREENS.forEach(function(s) {
	t.test(s.name + ": the passphrase dialog and its buttons fit on screen", async function() {
		await open(scenario(), s);
		await checks.openDialog(page);
		var l = await checks.layout(page);
		if (wantShots) {
			await shot("dialog-" + s.name);
		}
		console.log("     dialog " + (l.dialog.r - l.dialog.l) + "x" + (l.dialog.b - l.dialog.t) + " at " + l.dialog.l + "," + l.dialog.t +
			"; buttons " + l.buttons.map(function(b) { return b.caption + " " + (b.box.r - b.box.l) + "px"; }).join(", "));
		assert.deepStrictEqual(l.buttons.map(function(b) { return b.caption; }), ["Cancel", "Skip", "Back up"]);
		assert.deepStrictEqual(l.problems, []);
	});

	t.test(s.name + ": the empty-passphrase message fits too", async function() {
		await open(scenario(), s);
		await checks.openDialog(page);
		await checks.tapNode(page, checks.button("Back up"));
		assert.ok(await checks.errorShown(page), "no message for an empty passphrase");
		var l = await checks.layout(page);
		if (wantShots) {
			await shot("dialog-empty-" + s.name);
		}
		assert.deepStrictEqual(l.problems, []);
	});
});

t.test("Back up with an empty passphrase keeps the dialog open and starts nothing", async function() {
	await open(scenario());
	await checks.openDialog(page);
	await checks.tapNode(page, checks.button("Back up"));
	assert.ok(await checks.dialogOpen(page), "the dialog closed");
	assert.ok(await checks.errorShown(page), "no message saying a passphrase is needed");
	assert.deepStrictEqual(await startBackupCalls(), []);
});

t.test("a passphrase typed after the message starts the backup with it", async function() {
	await open(scenario());
	await checks.openDialog(page);
	await checks.tapNode(page, checks.button("Back up"));
	await checks.typePassphrase(page, "correct horse");
	await checks.tapNode(page, checks.button("Back up"));
	await page.waitFor("!(" + checks.app("return app.$.passphraseDialog.showing;") + ")", 5000);
	var calls = await startBackupCalls();
	assert.strictEqual(calls.length, 1);
	assert.strictEqual(calls[0].passphrase, "correct horse");
	assert.strictEqual(calls[0].full, false);
	assert.strictEqual(calls[0].remember, true, "Remember on this device is ticked by default");
});

t.test("Skip starts the backup without a passphrase", async function() {
	await open(scenario());
	await checks.openDialog(page);
	await checks.typePassphrase(page, "not used");
	await checks.tapNode(page, checks.button("Skip"));
	await page.waitFor("!(" + checks.app("return app.$.passphraseDialog.showing;") + ")", 5000);
	var calls = await startBackupCalls();
	assert.strictEqual(calls.length, 1);
	assert.ok(!("passphrase" in calls[0]), "a passphrase was sent: " + JSON.stringify(calls[0]));
	// Otherwise the service would use a saved passphrase, which Skip is not.
	assert.strictEqual(calls[0].skipPassphrase, true);
});

t.test("Cancel starts nothing", async function() {
	await open(scenario());
	await checks.openDialog(page);
	await checks.tapNode(page, checks.button("Cancel"));
	await page.waitFor("!(" + checks.app("return app.$.passphraseDialog.showing;") + ")", 5000);
	assert.deepStrictEqual(await startBackupCalls(), []);
});

t.test("the message is gone when the dialog opens again", async function() {
	await open(scenario());
	await checks.openDialog(page);
	await checks.tapNode(page, checks.button("Back up"));
	assert.ok(await checks.errorShown(page));
	await checks.tapNode(page, checks.button("Cancel"));
	await page.waitFor("!(" + checks.app("return app.$.passphraseDialog.showing;") + ")", 5000);
	await checks.openDialog(page);
	assert.ok(!(await checks.errorShown(page)), "the old message is still there");
});

t.test("with Saved passwords off, Back Up starts at once without asking", async function() {
	await open(scenario({passwords: false}));
	await page.waitFor(checks.app("return app.initialLoadComplete && !app.backupInProgress;"), 20000);
	await checks.tapNode(page, checks.app("return app.$.BackupProgressButton.hasNode();"));
	await page.waitFor("__MOCK__.calls.some(function(c){return c.url==='" + SERVICE + "startBackup';})", 5000);
	assert.ok(!(await checks.dialogOpen(page)), "asked for a passphrase anyway");
	var calls = await startBackupCalls();
	assert.ok(!("passphrase" in calls[0]));
});

/* ------------------------------------------------ the saved passphrase */

function callsTo(inMethod, inService) {
	var url = (inService || SERVICE) + inMethod;
	return page.eval("__MOCK__.calls.filter(function(c){return c.url===" + JSON.stringify(url) + ";}).map(function(c){return c.params;})");
}

var AUTH = "luna://com.webos.service.auth/";
var PP = "app.$.passphrasePage";

//* A button by caption inside a component's node (a dialog, a page).
function buttonIn(inOwnerExpr, inCaption) {
	return "(function(d){if(!d)return null;var b=d.querySelectorAll('.enyo-button');" +
		"for(var i=0;i<b.length;i++){if(b[i].textContent.trim()===" + JSON.stringify(inCaption) +
		"&&b[i].offsetHeight)return b[i];}return null;})(" + checks.app("return " + inOwnerExpr + ".hasNode();") + ")";
}

function inputOf(inComponentExpr) {
	return checks.app("var n=" + inComponentExpr + ".hasNode();return n&&n.querySelector('input');");
}

async function typeInto(inComponentExpr, inText) {
	var field = inputOf(inComponentExpr);
	await checks.tapNode(page, field);
	await page.waitFor(field + "===document.activeElement", 3000);
	await page.send("Input.insertText", {text: inText});
	await page.waitFor(field + ".value===" + JSON.stringify(inText), 3000);
}

function shown(inComponentExpr) {
	return page.eval(checks.app("var c=" + inComponentExpr + ";var n=c.hasNode();" +
		"return !!(n&&c.showing&&n.offsetHeight>0&&n.getBoundingClientRect().height>0);"));
}

async function openPassphrasePage() {
	await page.waitFor(checks.app("return app.initialLoadComplete;"), 20000);
	await page.eval(checks.app("app.showUserData();return true;"));
	await checks.tapNode(page, checks.app("return app.$.userDataPage.$.row_passphrase.hasNode();"));
	await page.waitFor(checks.app("return app.$.pane.getViewName()==='passphrasePage';"), 5000);
	await page.waitFor("__MOCK__.calls.filter(function(c){return c.url==='" + SERVICE + "getPassphraseInfo';}).length>=2", 5000);
	await checks.sleep(300);
}

t.test("the Show control in the backup prompt reveals what was typed, and it is masked again next time", async function() {
	await open(scenario());
	await checks.openDialog(page);
	await checks.typePassphrase(page, "correct horse");
	var field = inputOf("app.$.passphraseInput");
	assert.strictEqual(await page.eval(field + ".type"), "password");
	await checks.tapNode(page, checks.app("return app.$.passphraseInput.$.revealToggle.hasNode();"));
	assert.strictEqual(await page.eval(field + ".type"), "text", "Show did not reveal it");
	assert.strictEqual(await page.eval(field + ".value"), "correct horse");
	assert.strictEqual(await page.eval(field + ".getAttribute('autocorrect')"), "off", "autocorrect is on while shown");
	await checks.tapNode(page, checks.button("Cancel"));
	await page.waitFor("!(" + checks.app("return app.$.passphraseDialog.showing;") + ")", 5000);
	await checks.openDialog(page);
	assert.strictEqual(await page.eval(field + ".type"), "password", "still revealed when the dialog came back");
	assert.strictEqual(await page.eval(field + ".value"), "");
});

t.test("Remember unticked: the passphrase is for this backup only", async function() {
	await open(scenario());
	await checks.openDialog(page);
	await checks.tapNode(page, checks.app("return app.$.rememberCheck.hasNode();"));
	await checks.typePassphrase(page, "just once");
	await checks.tapNode(page, checks.button("Back up"));
	await page.waitFor("!(" + checks.app("return app.$.passphraseDialog.showing;") + ")", 5000);
	var calls = await startBackupCalls();
	assert.strictEqual(calls.length, 1);
	assert.strictEqual(calls[0].passphrase, "just once");
	assert.ok(!("remember" in calls[0]), "asked to remember: " + JSON.stringify(calls[0]));
});

t.test("with a passphrase saved, Back Up starts at once without asking", async function() {
	await open(scenario({saved: true}));
	await page.waitFor(checks.app("return app.initialLoadComplete && !app.backupInProgress && app.passphraseInfo;"), 20000);
	await checks.tapNode(page, checks.app("return app.$.BackupProgressButton.hasNode();"));
	await page.waitFor("__MOCK__.calls.some(function(c){return c.url==='" + SERVICE + "startBackup';})", 5000);
	assert.ok(!(await checks.dialogOpen(page)), "asked for a passphrase anyway");
	var calls = await startBackupCalls();
	assert.ok(!("passphrase" in calls[0]) && !("skipPassphrase" in calls[0]), JSON.stringify(calls[0]));
});

t.test("What to back up says whether the passphrase is saved, and opens its page", async function() {
	var sc = scenario({saved: true});
	await open(sc);
	await openPassphrasePage();
	assert.strictEqual(await page.eval(checks.app("return " + PP + ".$.statusLabel.getContent();")), "Saved on this device");
	assert.ok(await shown(PP + ".$.showButton"), "no Show passphrase button");
	assert.ok(await shown(PP + ".$.forgetButton"), "no Forget button");
	assert.strictEqual(await page.eval(checks.app("return " + PP + ".$.setButton.getCaption();")), "Change passphrase");
	await page.eval(checks.app("app.showUserData();return true;"));
	assert.strictEqual(await page.eval(checks.app("return app.$.userDataPage.$.detail_passphrase.getContent();")),
		"Saved on this device");
});

t.test("Show passphrase: the screen lock PIN, then the passphrase, as text", async function() {
	var sc = scenario({saved: true});
	sc.luna[AUTH + "getDeviceLockMode"] = {json: {lockMode: "pin", retriesLeft: 5}};
	sc.luna[AUTH + "matchDevicePasscode"] = {json: {unlockToken: "0123456789abcdef0123456789abcdef", tokenLifetime: 30}};
	sc.luna[SERVICE + "revealPassphrase"] = {json: {passphrase: "<b>tr0ub4dor</b> & 3"}};
	await open(sc);
	await openPassphrasePage();
	await checks.tapNode(page, buttonIn(PP + ".$.showButton.parent", "Show passphrase"));
	await page.waitFor(checks.app("return " + PP + ".$.passcodeInput.showing;"), 5000);
	await typeInto(PP + ".$.passcodeInput", "2468");
	assert.strictEqual(await page.eval(inputOf(PP + ".$.passcodeInput") + ".type"), "password",
		"the screen lock PIN is shown as typed");
	await checks.tapNode(page, buttonIn(PP + ".$.unlockDialog", "Confirm"));
	await page.waitFor(checks.app("return " + PP + ".$.revealDialog.showing;"), 5000);
	assert.deepStrictEqual(await callsTo("matchDevicePasscode", AUTH), [{passCode: "2468"}]);
	assert.deepStrictEqual(await callsTo("revealPassphrase"), [{token: "0123456789abcdef0123456789abcdef"}]);
	var text = await page.eval(checks.app("return " + PP + ".$.revealText.hasNode().textContent;"));
	assert.strictEqual(text, "<b>tr0ub4dor</b> & 3", "not shown as plain text");
	// Closed before the passphrase opens; the close is animated.
	await page.waitFor("!(" + checks.app("return " + PP + ".$.unlockDialog.showing;") + ")", 3000);
	// Out of sight, out of the page.
	await page.eval(checks.app(PP + ".windowDeactivated();return true;"));
	await page.waitFor("!(" + checks.app("return " + PP + ".$.revealDialog.showing;") + ")", 5000);
	assert.strictEqual(await page.eval(checks.app("return " + PP + ".$.revealText.getContent();")), "");
});

t.test("Show passphrase hides itself after its time", async function() {
	var sc = scenario({saved: true});
	sc.luna[AUTH + "getDeviceLockMode"] = {json: {lockMode: "password"}};
	sc.luna[AUTH + "matchDevicePasscode"] = {json: {unlockToken: "t"}};
	sc.luna[SERVICE + "revealPassphrase"] = {json: {passphrase: "pp"}};
	await open(sc);
	await openPassphrasePage();
	await page.eval(checks.app(PP + ".REVEAL_SECONDS = 1;return true;"));
	await checks.tapNode(page, buttonIn(PP + ".$.showButton.parent", "Show passphrase"));
	await page.waitFor(checks.app("return " + PP + ".$.passcodeInput.showing;"), 5000);
	await typeInto(PP + ".$.passcodeInput", "hunter22");
	await checks.tapNode(page, buttonIn(PP + ".$.unlockDialog", "Confirm"));
	await page.waitFor(checks.app("return " + PP + ".$.revealDialog.showing;"), 5000);
	await page.waitFor("!(" + checks.app("return " + PP + ".$.revealDialog.showing;") + ")", 5000);
	assert.strictEqual(await page.eval(checks.app("return " + PP + ".$.revealText.getContent();")), "");
});

t.test("a card sent to the background while the PIN is checked never shows the passphrase", async function() {
	var sc = scenario({saved: true});
	sc.luna[AUTH + "getDeviceLockMode"] = {json: {lockMode: "pin"}};
	// Answered late: the card goes to the background first.
	sc.luna[AUTH + "matchDevicePasscode"] = {json: {unlockToken: "late"}, delay: 1500};
	sc.luna[SERVICE + "revealPassphrase"] = {json: {passphrase: "pp"}};
	await open(sc);
	await openPassphrasePage();
	await checks.tapNode(page, buttonIn(PP + ".$.showButton.parent", "Show passphrase"));
	await page.waitFor(checks.app("return " + PP + ".$.passcodeInput.showing;"), 5000);
	await typeInto(PP + ".$.passcodeInput", "2468");
	await checks.tapNode(page, buttonIn(PP + ".$.unlockDialog", "Confirm"));
	await page.eval(checks.app(PP + ".windowDeactivated();return true;"));
	await checks.sleep(2500);
	assert.deepStrictEqual(await callsTo("matchDevicePasscode", AUTH), [{passCode: "2468"}]);
	assert.deepStrictEqual(await callsTo("revealPassphrase"), [], "the late token was spent");
	assert.ok(!(await shown(PP + ".$.revealDialog")), "the passphrase opened in a background card");
});

t.test("a wrong screen lock PIN says how many tries are left and shows nothing", async function() {
	var sc = scenario({saved: true});
	sc.luna[AUTH + "getDeviceLockMode"] = {json: {lockMode: "pin"}};
	sc.luna[AUTH + "matchDevicePasscode"] = {error: {lockedOut: false, retriesLeft: 4}};
	await open(sc);
	await openPassphrasePage();
	await checks.tapNode(page, buttonIn(PP + ".$.showButton.parent", "Show passphrase"));
	await page.waitFor(checks.app("return " + PP + ".$.passcodeInput.showing;"), 5000);
	await typeInto(PP + ".$.passcodeInput", "1111");
	await checks.tapNode(page, buttonIn(PP + ".$.unlockDialog", "Confirm"));
	await page.waitFor(checks.app("return " + PP + ".$.unlockError.showing;"), 5000);
	assert.match(await page.eval(checks.app("return " + PP + ".$.unlockError.getContent();")), /4 tries left/);
	assert.deepStrictEqual(await callsTo("revealPassphrase"), []);
	assert.strictEqual(await page.eval(inputOf(PP + ".$.passcodeInput") + ".value"), "", "the wrong PIN stays in the field");
});

t.test("a pattern lock is entered by tapping its dots in order", async function() {
	var sc = scenario({saved: true});
	sc.luna[AUTH + "getDeviceLockMode"] = {json: {lockMode: "pattern"}};
	sc.luna[AUTH + "matchDevicePasscode"] = {json: {unlockToken: "t"}};
	sc.luna[SERVICE + "revealPassphrase"] = {json: {passphrase: "pp"}};
	await open(sc);
	await openPassphrasePage();
	await checks.tapNode(page, buttonIn(PP + ".$.showButton.parent", "Show passphrase"));
	await page.waitFor(checks.app("return " + PP + ".$.patternGrid.showing;"), 5000);
	var grid = PP + ".$.patternGrid";
	for (var dot of ["1", "2", "3", "6", "9", "2"]) {
		await checks.tapNode(page, buttonIn(grid, dot));
	}
	await checks.tapNode(page, buttonIn(PP + ".$.unlockDialog", "Confirm"));
	await page.waitFor(checks.app("return " + PP + ".$.revealDialog.showing;"), 5000);
	// The lock screen's own form: indices from 0, each dot once.
	assert.deepStrictEqual(await callsTo("matchDevicePasscode", AUTH), [{passCode: "0-1-2-5-8"}]);
});

t.test("with no screen lock set, the passphrase cannot be shown", async function() {
	var sc = scenario({saved: true});
	sc.luna[AUTH + "getDeviceLockMode"] = {json: {lockMode: "none"}};
	await open(sc);
	await openPassphrasePage();
	await checks.tapNode(page, buttonIn(PP + ".$.showButton.parent", "Show passphrase"));
	await page.waitFor(checks.app("return /Set a screen lock/.test(" + PP + ".$.unlockText.getContent());"), 5000);
	assert.ok(await page.eval(checks.app("return " + PP + ".$.unlockAccept.getDisabled();")), "Confirm is available");
	assert.ok(!(await shown(PP + ".$.passcodeInput")) && !(await shown(PP + ".$.patternGrid")));
});

t.test("where nothing can confirm the screen lock, there is no Show passphrase", async function() {
	await open(scenario({saved: true, canReveal: false}));
	await openPassphrasePage();
	assert.ok(!(await shown(PP + ".$.showButton")), "Show passphrase offered without a way to confirm");
	assert.ok(await shown(PP + ".$.forgetButton"));
});

t.test("saving a passphrase: typed twice, and the two must match", async function() {
	var sc = scenario();
	sc.luna[SERVICE + "setPassphrase"] = {json: {saved: true, passphraseId: "x"}};
	await open(sc);
	await openPassphrasePage();
	assert.strictEqual(await page.eval(checks.app("return " + PP + ".$.statusLabel.getContent();")), "Not saved");
	await checks.tapNode(page, buttonIn(PP + ".$.setButton.parent", "Save a passphrase"));
	await page.waitFor(checks.app("return " + PP + ".$.setDialog.showing;"), 5000);
	assert.ok(!(await shown(PP + ".$.currentInput")), "asks for a current passphrase when none is saved");
	await typeInto(PP + ".$.newInput", "new one");
	await typeInto(PP + ".$.confirmInput", "new on");
	await checks.tapNode(page, buttonIn(PP + ".$.setDialog", "Save"));
	await page.waitFor(checks.app("return " + PP + ".$.setError.showing;"), 3000);
	assert.match(await page.eval(checks.app("return " + PP + ".$.setError.getContent();")), /do not match/);
	assert.deepStrictEqual(await callsTo("setPassphrase"), []);
	await page.send("Input.insertText", {text: "e"});
	await checks.tapNode(page, buttonIn(PP + ".$.setDialog", "Save"));
	await page.waitFor("!(" + checks.app("return " + PP + ".$.setDialog.showing;") + ")", 5000);
	assert.deepStrictEqual(await callsTo("setPassphrase"), [{passphrase: "new one"}]);
});

t.test("the Change dialog labels its three fields, so they are told apart once filled", async function() {
	await open(scenario({saved: true}));
	await openPassphrasePage();
	await checks.tapNode(page, buttonIn(PP + ".$.setButton.parent", "Change passphrase"));
	await page.waitFor(checks.app("return " + PP + ".$.setDialog.showing;"), 5000);
	await typeInto(PP + ".$.currentInput", "a");
	await typeInto(PP + ".$.newInput", "b");
	await typeInto(PP + ".$.confirmInput", "b");
	var labels = await page.eval("(function(d){var l=d.querySelectorAll('.passphrase-field-label'),o=[];" +
		"for(var i=0;i<l.length;i++){if(l[i].offsetHeight)o.push(l[i].textContent.trim());}return o;})(" +
		checks.app("return " + PP + ".$.setDialog.hasNode();") + ")");
	assert.deepStrictEqual(labels, ["Current passphrase", "New passphrase", "New passphrase again"]);
});

t.test("saving a first passphrase has no Current label", async function() {
	await open(scenario());
	await openPassphrasePage();
	await checks.tapNode(page, buttonIn(PP + ".$.setButton.parent", "Save a passphrase"));
	await page.waitFor(checks.app("return " + PP + ".$.setDialog.showing;"), 5000);
	assert.ok(!(await shown(PP + ".$.currentLabel")), "Current passphrase label with nothing saved");
});

t.test("changing the passphrase takes the current one, and says when it is wrong", async function() {
	var sc = scenario({saved: true});
	sc.luna[SERVICE + "setPassphrase"] = {error: {errorCode: "WRONG_PASSPHRASE", errorText: "That is not the saved passphrase."}};
	await open(sc);
	await openPassphrasePage();
	await checks.tapNode(page, buttonIn(PP + ".$.setButton.parent", "Change passphrase"));
	await page.waitFor(checks.app("return " + PP + ".$.setDialog.showing;"), 5000);
	assert.ok(await shown(PP + ".$.currentInput"), "no field for the current passphrase");
	await checks.tapNode(page, buttonIn(PP + ".$.setDialog", "Save"));
	assert.match(await page.eval(checks.app("return " + PP + ".$.setError.getContent();")), /current passphrase/);
	await typeInto(PP + ".$.currentInput", "old");
	await typeInto(PP + ".$.newInput", "new");
	await typeInto(PP + ".$.confirmInput", "new");
	await checks.tapNode(page, buttonIn(PP + ".$.setDialog", "Save"));
	await page.waitFor(checks.app("return /not the current/.test(" + PP + ".$.setError.getContent());"), 5000);
	assert.deepStrictEqual(await callsTo("setPassphrase"), [{passphrase: "new", currentPassphrase: "old"}]);
	assert.ok(await shown(PP + ".$.setDialog"), "the dialog closed on a wrong passphrase");
});

t.test("forgetting the passphrase takes the current one", async function() {
	var sc = scenario({saved: true});
	sc.luna[SERVICE + "forgetPassphrase"] = {json: {saved: false}};
	await open(sc);
	await openPassphrasePage();
	await checks.tapNode(page, buttonIn(PP + ".$.forgetButton.parent", "Forget passphrase"));
	await page.waitFor(checks.app("return " + PP + ".$.forgetDialog.showing;"), 5000);
	await typeInto(PP + ".$.forgetInput", "old");
	await checks.tapNode(page, buttonIn(PP + ".$.forgetDialog", "Forget"));
	await page.waitFor("!(" + checks.app("return " + PP + ".$.forgetDialog.showing;") + ")", 5000);
	assert.deepStrictEqual(await callsTo("forgetPassphrase"), [{currentPassphrase: "old"}]);
});

/* ------------------------------------------- restore and the saved passphrase */

var RP = "app.$.restorePage.$.restoringPage";

function restoreCalls() {
	return callsTo("restore");
}

t.test("restoring a backup made under the saved passphrase does not ask for it", async function() {
	var sc = scenario({saved: true});
	sc.luna[SERVICE + "restore"] = {never: true};
	await open(sc);
	await page.waitFor(checks.app("return app.initialLoadComplete;"), 20000);
	await page.eval(checks.app("app.$.restorePage.startWithManifest('000003-abc', true, '0123456789abcdef0123456789abcdef');return true;"));
	await page.waitFor("__MOCK__.calls.some(function(c){return c.url==='" + SERVICE + "restore';})", 5000);
	assert.ok(!(await shown(RP + ".$.passphrasePopup")), "asked anyway");
	var calls = await restoreCalls();
	assert.ok(!calls[0].passphrase && !calls[0].skipPassphrase, JSON.stringify(calls[0]));
});

t.test("restoring one made under another passphrase asks, without offering to remember over the saved one", async function() {
	var sc = scenario({saved: true});
	sc.luna[SERVICE + "restore"] = {never: true};
	await open(sc);
	await page.waitFor(checks.app("return app.initialLoadComplete;"), 20000);
	await page.eval(checks.app("app.$.restorePage.startWithManifest('000003-abc', true, 'ffffffffffffffffffffffffffffffff');return true;"));
	await page.waitFor(checks.app("return " + RP + ".$.passphrasePopup.showing;"), 5000);
	assert.ok(!(await shown(RP + ".$.rememberRow")), "offers to remember with one already saved");
	await checks.tapNode(page, buttonIn(RP + ".$.passphrasePopup", "Skip"));
	await page.waitFor("__MOCK__.calls.some(function(c){return c.url==='" + SERVICE + "restore';})", 5000);
	var calls = await restoreCalls();
	assert.strictEqual(calls[0].skipPassphrase, true, "Skip would still use the saved passphrase");
});

t.test("restoring with nothing saved asks, and can remember what was typed", async function() {
	var sc = scenario();
	sc.luna[SERVICE + "restore"] = {never: true};
	await open(sc);
	await page.waitFor(checks.app("return app.initialLoadComplete;"), 20000);
	await page.eval(checks.app("app.$.restorePage.startWithManifest('000003-abc', true);return true;"));
	await page.waitFor(checks.app("return " + RP + ".$.passphrasePopup.showing;"), 5000);
	assert.ok(await shown(RP + ".$.rememberRow"), "no Remember on this device");
	await typeInto(RP + ".$.passphraseInput", "from before");
	await checks.tapNode(page, buttonIn(RP + ".$.passphrasePopup", "Restore"));
	await page.waitFor("__MOCK__.calls.some(function(c){return c.url==='" + SERVICE + "restore';})", 5000);
	var calls = await restoreCalls();
	assert.strictEqual(calls[0].passphrase, "from before");
	assert.strictEqual(calls[0].remember, true);
});

(async function() {
	if (!fs.existsSync(path.join(enyoDir, "framework", "enyo.js"))) {
		console.error("Enyo 0.10 not found at " + enyoDir + "\nFetch it from a LuneOS device:\n" +
			"  adb -s <serial> pull /usr/palm/frameworks/enyo/0.10 test-output/enyo-0.10");
		process.exit(2);
	}
	// One served root: the app under /app, Enyo where index.html asks for it.
	root = path.join(out, "web-root");
	fs.rmSync(root, {recursive: true, force: true});
	fs.mkdirSync(path.join(root, "usr", "palm", "frameworks", "enyo"), {recursive: true});
	fs.symlinkSync(path.join(repo, "com.palm.app.backup"), path.join(root, "app"));
	fs.symlinkSync(enyoDir, path.join(root, "usr", "palm", "frameworks", "enyo", "0.10"));

	server = await serverLib.start(root);
	browser = await browserLib.launch({profileDir: path.join(out, "profile-" + process.pid)});
	await t.run({
		afterEach: async function() {
			if (!page) {
				return;
			}
			assert.deepStrictEqual(page.errors, [], "page errors");
			var unmocked = await page.eval("__MOCK__.calls.filter(function(c){return c.unmocked;}).map(function(c){return c.url;})");
			assert.deepStrictEqual(unmocked, [], "luna calls the scenario does not answer");
		},
		onFailure: async function(inTest) {
			if (page) {
				await page.screenshot(path.join(shotsDir, "FAIL-" + inTest.name.replace(/[^\w.-]+/g, "_") + ".png"));
			}
		},
		after: async function() {
			if (page) {
				await page.close();
			}
			await browser.close();
			await server.stop();
			fs.rmSync(path.join(out, "profile-" + process.pid), {recursive: true, force: true});
		}
	});
})();
