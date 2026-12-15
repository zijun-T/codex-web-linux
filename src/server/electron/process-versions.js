Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
var electron_versions_default = {
	electron: "41.2.0",
	chrome: "157.0.8103.78"
};
//#endregion
//#region src/server/electron/process-versions.ts
function installElectronProcessVersions() {
	for (const [name, version] of Object.entries(electron_versions_default)) if (!process.versions[name]) Object.defineProperty(process.versions, name, {
		value: version,
		configurable: true,
		enumerable: true
	});
}
//#endregion
exports.installElectronProcessVersions = installElectronProcessVersions;

//# sourceMappingURL=process-versions.js.map