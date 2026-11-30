const fs = require("fs");
const path = require("path");
const { createRunOncePlugin, withInfoPlist, withXcodeProject } = require("@expo/config-plugins");

const TARGET_NAME = "LockScreenSummaryWidget";
const GROUP_PATH = "../modules/lock-screen-summary";
const INFO_PLIST = `${GROUP_PATH}/widget/Info.plist`;
const SOURCE_FILES = ["ios/TodaySummaryAttributes.swift", "widget/LockScreenSummaryWidget.swift"];
const FRAMEWORKS = ["SwiftUI.framework", "WidgetKit.framework", "ActivityKit.framework"];

function extensionBundleId(bundleIdentifier) {
  const base = bundleIdentifier || "com.fitlogr.app";
  return `${base}.LockScreenSummaryWidget`;
}

function applyLiveActivityPlist(plist) {
  plist.NSSupportsLiveActivities = true;
  plist.NSSupportsLiveActivitiesFrequentUpdates = false;
  return plist;
}

function unquote(value) {
  if (value == null) return undefined;
  const text = String(value);
  return text.startsWith('"') && text.endsWith('"') ? text.slice(1, -1) : text;
}

function quote(value) {
  return `"${value}"`;
}

function ensureSection(project, name) {
  if (!project.hash.project.objects[name]) project.hash.project.objects[name] = {};
}

function findTarget(project, name) {
  const section = project.pbxNativeTargetSection();
  for (const key of Object.keys(section)) {
    if (key.endsWith("_comment")) continue;
    if (unquote(section[key]?.name) === name) return { uuid: key, target: section[key] };
  }
  return null;
}

function appBuildSettings(project) {
  const app = project.getFirstTarget().firstTarget;
  const list = project.pbxXCConfigurationList()?.[app.buildConfigurationList];
  const configs = project.pbxXCBuildConfigurationSection();
  const merged = {};
  for (const entry of list?.buildConfigurations ?? []) {
    const config = configs[entry.value];
    if (config?.buildSettings) Object.assign(merged, config.buildSettings);
  }
  return merged;
}

function setTargetSettings(project, targetUuid, settings) {
  const target = project.pbxNativeTargetSection()[targetUuid];
  const list = project.pbxXCConfigurationList()?.[target.buildConfigurationList];
  const configs = project.pbxXCBuildConfigurationSection();
  for (const entry of list?.buildConfigurations ?? []) {
    const config = configs[entry.value];
    if (!config?.buildSettings) continue;
    Object.assign(config.buildSettings, settings);
  }
}

/** node-xcode stores missing file fields as the value undefined, which it then writes literally. */
function omitEmptyFileFields(project) {
  for (const sectionName of ["PBXFileReference", "PBXBuildFile"]) {
    const section = project.hash.project.objects[sectionName];
    if (!section) continue;
    for (const key of Object.keys(section)) {
      const entry = section[key];
      if (!entry || typeof entry !== "object") continue;
      for (const field of Object.keys(entry)) {
        if (entry[field] == null || entry[field] === "undefined") delete entry[field];
      }
    }
  }
}

function renameEmbedPhase(project) {
  const section = project.hash.project.objects.PBXCopyFilesBuildPhase;
  if (!section) return;
  for (const key of Object.keys(section)) {
    if (!key.endsWith("_comment") || section[key] !== "Copy Files") continue;
    const phase = section[key.replace(/_comment$/, "")];
    if (!phase || phase.dstSubfolderSpec !== 13) continue;
    section[key] = "Embed App Extensions";
    phase.name = '"Embed App Extensions"';
  }
  const app = project.getFirstTarget().firstTarget;
  for (const phase of app.buildPhases ?? []) {
    if (phase.comment === "Copy Files") phase.comment = "Embed App Extensions";
  }
}

function ensureSourceGroup(project) {
  const existingKey = Object.keys(project.hash.project.objects.PBXGroup).find((key) => {
    if (!key.endsWith("_comment")) return false;
    return project.hash.project.objects.PBXGroup[key] === TARGET_NAME;
  });
  if (existingKey) return existingKey.replace(/_comment$/, "");
  const created = project.addPbxGroup([], TARGET_NAME, GROUP_PATH, '"<group>"');
  const mainGroupId = project.getFirstProject().firstProject.mainGroup;
  const mainGroup = project.getPBXGroupByKey(mainGroupId);
  mainGroup.children.push({ value: created.uuid, comment: TARGET_NAME });
  return created.uuid;
}

function ensureWidgetTarget(project, options = {}) {
  ensureSection(project, "PBXTargetDependency");
  ensureSection(project, "PBXContainerItemProxy");
  ensureSection(project, "PBXCopyFilesBuildPhase");
  ensureSection(project, "PBXBuildFile");
  ensureSection(project, "PBXFileReference");
  ensureSection(project, "PBXSourcesBuildPhase");
  ensureSection(project, "PBXFrameworksBuildPhase");
  ensureSection(project, "PBXGroup");
  ensureSection(project, "XCBuildConfiguration");
  ensureSection(project, "XCConfigurationList");

  if (findTarget(project, TARGET_NAME)) return project;

  const bundleIdentifier = options.bundleIdentifier || extensionBundleId(options.appBundleIdentifier);
  const target = project.addTarget(TARGET_NAME, "app_extension", TARGET_NAME, bundleIdentifier);
  renameEmbedPhase(project);

  const inherited = appBuildSettings(project);
  const marketingVersion = options.marketingVersion || unquote(inherited.MARKETING_VERSION) || "1.0.0";
  const settings = {
    INFOPLIST_FILE: quote(INFO_PLIST),
    IPHONEOS_DEPLOYMENT_TARGET: "16.2",
    PRODUCT_BUNDLE_IDENTIFIER: quote(bundleIdentifier),
    PRODUCT_NAME: quote(TARGET_NAME),
    CODE_SIGN_STYLE: inherited.CODE_SIGN_STYLE || "Automatic",
    SWIFT_VERSION: inherited.SWIFT_VERSION || "5.0",
    MARKETING_VERSION: quote(marketingVersion),
    CURRENT_PROJECT_VERSION: options.buildNumber || inherited.CURRENT_PROJECT_VERSION || "1",
    TARGETED_DEVICE_FAMILY: inherited.TARGETED_DEVICE_FAMILY || quote("1,2"),
    GENERATE_INFOPLIST_FILE: "NO",
    APPLICATION_EXTENSION_API_ONLY: "YES",
    SKIP_INSTALL: "YES",
    CLANG_ENABLE_MODULES: "YES",
  };
  if (inherited.DEVELOPMENT_TEAM) settings.DEVELOPMENT_TEAM = inherited.DEVELOPMENT_TEAM;
  setTargetSettings(project, target.uuid, settings);

  project.addBuildPhase([], "PBXSourcesBuildPhase", "Sources", target.uuid);
  project.addBuildPhase([], "PBXFrameworksBuildPhase", "Frameworks", target.uuid);
  const group = ensureSourceGroup(project);
  for (const file of SOURCE_FILES) {
    project.addSourceFile(file, { target: target.uuid }, group);
  }
  for (const framework of FRAMEWORKS) {
    project.addFramework(framework, { target: target.uuid });
  }
  omitEmptyFileFields(project);
  return project;
}

function assertWidgetSources(iosRoot) {
  const moduleRoot = path.resolve(iosRoot, GROUP_PATH);
  for (const relative of [...SOURCE_FILES, "widget/Info.plist", "ios/LockScreenSummaryModule.swift", "ios/LockScreenSummary.podspec"]) {
    if (!fs.existsSync(path.join(moduleRoot, relative))) {
      throw new Error(`lock-screen-summary is missing ${relative}`);
    }
  }
}

function withLockScreenSummary(config) {
  config = withInfoPlist(config, (next) => {
    applyLiveActivityPlist(next.modResults);
    return next;
  });
  config = withXcodeProject(config, (next) => {
    assertWidgetSources(next.modRequest.platformProjectRoot);
    ensureWidgetTarget(next.modResults, {
      bundleIdentifier: extensionBundleId(next.ios?.bundleIdentifier),
      marketingVersion: next.version || "1.0.0",
    });
    return next;
  });
  return config;
}

const plugin = createRunOncePlugin(withLockScreenSummary, "lock-screen-summary", "0.1.0");
plugin.applyLiveActivityPlist = applyLiveActivityPlist;
plugin.ensureWidgetTarget = ensureWidgetTarget;
plugin.extensionBundleId = extensionBundleId;
plugin.TARGET_NAME = TARGET_NAME;
plugin.INFO_PLIST = INFO_PLIST;
plugin.SOURCE_FILES = SOURCE_FILES;
plugin.GROUP_PATH = GROUP_PATH;

module.exports = plugin;
