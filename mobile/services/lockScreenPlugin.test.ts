import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import config from "../app.config";

const require = createRequire(import.meta.url);
const mobileRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const moduleRoot = join(mobileRoot, "modules/lock-screen-summary");
const plugin = require(join(moduleRoot, "app.plugin.js"));
const xcode = require("xcode");

const FIXTURE = `// !$*UTF8*$!
{
	archiveVersion = 1;
	classes = {
	};
	objectVersion = 54;
	objects = {

/* Begin PBXBuildFile section */
		AA0000000000000000000002 /* fitlogr.app in Products */ = {isa = PBXBuildFile; fileRef = AA0000000000000000000001 /* fitlogr.app */; };
/* End PBXBuildFile section */

/* Begin PBXFileReference section */
		AA0000000000000000000001 /* fitlogr.app */ = {isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = fitlogr.app; sourceTree = BUILT_PRODUCTS_DIR; };
/* End PBXFileReference section */

/* Begin PBXFrameworksBuildPhase section */
		AA0000000000000000000004 /* Frameworks */ = {
			isa = PBXFrameworksBuildPhase;
			buildActionMask = 2147483647;
			files = (
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
/* End PBXFrameworksBuildPhase section */

/* Begin PBXGroup section */
		AA0000000000000000000006 /* Products */ = {
			isa = PBXGroup;
			children = (
				AA0000000000000000000001 /* fitlogr.app */,
			);
			name = Products;
			sourceTree = "<group>";
		};
		AA0000000000000000000007 /* Frameworks */ = {
			isa = PBXGroup;
			children = (
			);
			name = Frameworks;
			sourceTree = "<group>";
		};
		AA0000000000000000000008 = {
			isa = PBXGroup;
			children = (
				AA0000000000000000000006 /* Products */,
				AA0000000000000000000007 /* Frameworks */,
			);
			sourceTree = "<group>";
		};
/* End PBXGroup section */

/* Begin PBXNativeTarget section */
		AA000000000000000000000F /* fitlogr */ = {
			isa = PBXNativeTarget;
			buildConfigurationList = AA000000000000000000000B /* Build configuration list for PBXNativeTarget "fitlogr" */;
			buildPhases = (
				AA0000000000000000000003 /* Sources */,
				AA0000000000000000000004 /* Frameworks */,
				AA0000000000000000000005 /* Resources */,
			);
			buildRules = (
			);
			dependencies = (
			);
			name = fitlogr;
			productName = fitlogr;
			productReference = AA0000000000000000000001 /* fitlogr.app */;
			productType = "com.apple.product-type.application";
		};
/* End PBXNativeTarget section */

/* Begin PBXProject section */
		AA0000000000000000000010 /* Project object */ = {
			isa = PBXProject;
			buildConfigurationList = AA000000000000000000000E /* Build configuration list for PBXProject "fitlogr" */;
			compatibilityVersion = "Xcode 14.0";
			mainGroup = AA0000000000000000000008;
			productRefGroup = AA0000000000000000000006 /* Products */;
			targets = (
				AA000000000000000000000F /* fitlogr */,
			);
		};
/* End PBXProject section */

/* Begin PBXResourcesBuildPhase section */
		AA0000000000000000000005 /* Resources */ = {
			isa = PBXResourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
/* End PBXResourcesBuildPhase section */

/* Begin PBXSourcesBuildPhase section */
		AA0000000000000000000003 /* Sources */ = {
			isa = PBXSourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
/* End PBXSourcesBuildPhase section */

/* Begin XCBuildConfiguration section */
		AA0000000000000000000009 /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				CODE_SIGN_STYLE = Automatic;
				CURRENT_PROJECT_VERSION = 1;
				DEVELOPMENT_TEAM = 52698N86PY;
				IPHONEOS_DEPLOYMENT_TARGET = 16.4;
				MARKETING_VERSION = 0.2.0;
				PRODUCT_BUNDLE_IDENTIFIER = com.fitlogr.app;
				PRODUCT_NAME = fitlogr;
				SWIFT_VERSION = 5.0;
			};
			name = Debug;
		};
		AA000000000000000000000A /* Release */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				CODE_SIGN_STYLE = Automatic;
				CURRENT_PROJECT_VERSION = 1;
				DEVELOPMENT_TEAM = 52698N86PY;
				IPHONEOS_DEPLOYMENT_TARGET = 16.4;
				MARKETING_VERSION = 0.2.0;
				PRODUCT_BUNDLE_IDENTIFIER = com.fitlogr.app;
				PRODUCT_NAME = fitlogr;
				SWIFT_VERSION = 5.0;
			};
			name = Release;
		};
		AA000000000000000000000C /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				IPHONEOS_DEPLOYMENT_TARGET = 16.4;
			};
			name = Debug;
		};
		AA000000000000000000000D /* Release */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				IPHONEOS_DEPLOYMENT_TARGET = 16.4;
			};
			name = Release;
		};
/* End XCBuildConfiguration section */

/* Begin XCConfigurationList section */
		AA000000000000000000000B /* Build configuration list for PBXNativeTarget "fitlogr" */ = {
			isa = XCConfigurationList;
			buildConfigurations = (
				AA0000000000000000000009 /* Debug */,
				AA000000000000000000000A /* Release */,
			);
			defaultConfigurationIsVisible = 0;
			defaultConfigurationName = Release;
		};
		AA000000000000000000000E /* Build configuration list for PBXProject "fitlogr" */ = {
			isa = XCConfigurationList;
			buildConfigurations = (
				AA000000000000000000000C /* Debug */,
				AA000000000000000000000D /* Release */,
			);
			defaultConfigurationIsVisible = 0;
			defaultConfigurationName = Release;
		};
/* End XCConfigurationList section */
	};
	rootObject = AA0000000000000000000010 /* Project object */;
}
`;

function unquote(value: unknown): string {
  const text = String(value ?? "");
  return text.startsWith('"') && text.endsWith('"') ? text.slice(1, -1) : text;
}

function parseProject() {
  const path = join(tmpdir(), `fitlogr-lock-screen-${process.pid}.pbxproj`);
  require("node:fs").writeFileSync(path, FIXTURE);
  const project = xcode.project(path);
  project.parseSync();
  return project;
}

function targets(project: { pbxNativeTargetSection: () => Record<string, { isa?: string; name?: string }> }) {
  return Object.entries(project.pbxNativeTargetSection()).filter(([key, value]) => !key.endsWith("_comment") && value?.isa === "PBXNativeTarget");
}

function widgetTarget(project: ReturnType<typeof parseProject>) {
  const found = targets(project).find(([, value]) => unquote(value.name) === plugin.TARGET_NAME);
  expect(found).toBeTruthy();
  return { uuid: found![0], target: found![1] as { buildConfigurationList: string; buildPhases: { value: string; comment: string }[]; productType: string } };
}

function settingsFor(project: ReturnType<typeof parseProject>, listId: string) {
  const list = project.pbxXCConfigurationList()[listId];
  const configs = project.pbxXCBuildConfigurationSection();
  return list.buildConfigurations.map((entry: { value: string }) => configs[entry.value].buildSettings);
}

function phaseFiles(project: ReturnType<typeof parseProject>, targetUuid: string, comment: string, isa: string) {
  const target = project.pbxNativeTargetSection()[targetUuid];
  const phase = target.buildPhases.find((entry: { comment: string }) => entry.comment === comment);
  expect(phase, comment).toBeTruthy();
  return project.hash.project.objects[isa][phase.value].files.map((file: { comment: string }) => file.comment);
}

describe("lock screen config plugin", () => {
  it("turns on Live Activities and registers the extension for EAS signing", () => {
    const plist: Record<string, unknown> = {};
    plugin.applyLiveActivityPlist(plist);
    expect(plist).toEqual({ NSSupportsLiveActivities: true, NSSupportsLiveActivitiesFrequentUpdates: false });
    expect(plugin.extensionBundleId("com.fitlogr.app")).toBe("com.fitlogr.app.LockScreenSummaryWidget");
    expect(config.extra?.eas?.build?.experimental?.ios?.appExtensions).toEqual([
      { targetName: "LockScreenSummaryWidget", bundleIdentifier: "com.fitlogr.app.LockScreenSummaryWidget" },
    ]);
    expect(config.plugins).toContain("./modules/lock-screen-summary/app.plugin.js");
    expect(config.ios?.infoPlist?.NSSupportsLiveActivities).toBe(true);
    expect(config.scheme).toBe("fitlogr");
  });

  it("adds one widget extension target, embeds it, and shares the attributes file", () => {
    const project = parseProject();
    plugin.ensureWidgetTarget(project, { bundleIdentifier: "com.fitlogr.app.LockScreenSummaryWidget" });
    plugin.ensureWidgetTarget(project, { bundleIdentifier: "com.fitlogr.app.LockScreenSummaryWidget" });

    const widgets = targets(project).filter(([, value]) => unquote(value.name) === "LockScreenSummaryWidget");
    expect(widgets).toHaveLength(1);
    const widget = widgetTarget(project);
    expect(unquote(widget.target.productType)).toBe("com.apple.product-type.app-extension");

    const settings = settingsFor(project, widget.target.buildConfigurationList);
    expect(settings).toHaveLength(2);
    for (const build of settings) {
      expect(unquote(build.PRODUCT_BUNDLE_IDENTIFIER)).toBe("com.fitlogr.app.LockScreenSummaryWidget");
      expect(String(build.IPHONEOS_DEPLOYMENT_TARGET)).toBe("16.2");
      expect(unquote(build.INFOPLIST_FILE)).toBe("../modules/lock-screen-summary/widget/Info.plist");
      expect(unquote(build.DEVELOPMENT_TEAM)).toBe("52698N86PY");
      expect(unquote(build.CODE_SIGN_STYLE)).toBe("Automatic");
      expect(String(build.APPLICATION_EXTENSION_API_ONLY)).toBe("YES");
      expect(String(build.GENERATE_INFOPLIST_FILE)).toBe("NO");
    }

    const widgetSources = phaseFiles(project, widget.uuid, "Sources", "PBXSourcesBuildPhase").join("\n");
    expect(widgetSources).toContain("TodaySummaryAttributes.swift");
    expect(widgetSources).toContain("LockScreenSummaryWidget.swift");
    const app = targets(project).find(([, value]) => unquote(value.name) === "fitlogr");
    const appSources = phaseFiles(project, app![0], "Sources", "PBXSourcesBuildPhase").join("\n");
    expect(appSources).not.toContain("LockScreenSummaryWidget.swift");
    expect(appSources).not.toContain("TodaySummaryAttributes.swift");

    const embed = Object.values(project.hash.project.objects.PBXCopyFilesBuildPhase).filter(
      (phase) => phase && typeof phase === "object" && (phase as { dstSubfolderSpec?: number }).dstSubfolderSpec === 13,
    );
    expect(embed).toHaveLength(1);
    const files = (embed[0] as { files: { comment: string }[] }).files.map((file) => file.comment).join("\n");
    expect(files).toContain("LockScreenSummaryWidget.appex");

    const group = Object.values(project.hash.project.objects.PBXGroup).find(
      (entry) => entry && typeof entry === "object" && (entry as { name?: string }).name === "LockScreenSummaryWidget",
    ) as { path?: string } | undefined;
    expect(group?.path).toBe("../modules/lock-screen-summary");
    expect(project.writeSync()).not.toContain("= undefined");
    for (const build of settingsFor(project, widget.target.buildConfigurationList)) {
      expect(unquote(build.MARKETING_VERSION)).toBe("0.2.0");
    }
  });

  it("keeps the podspec where autolinking finds it and shares one attributes definition", () => {
    const podspec = join(moduleRoot, "ios/LockScreenSummary.podspec");
    expect(readFileSync(podspec, "utf8")).toContain("s.source_files = '**/*.{h,m,mm,swift}'");
    expect(readFileSync(join(moduleRoot, "expo-module.config.json"), "utf8")).toContain("LockScreenSummaryModule");
    const attributes = readFileSync(join(moduleRoot, "ios/TodaySummaryAttributes.swift"), "utf8");
    for (const field of ["dateISO", "caloriesRemaining", "percentUsed", "eatenKcal", "burnedKcal", "proteinGoalG", "carbsGoalG", "fatGoalG"]) {
      expect(attributes).toContain(field);
    }
    const widget = readFileSync(join(moduleRoot, "widget/LockScreenSummaryWidget.swift"), "utf8");
    const info = readFileSync(join(moduleRoot, "widget/Info.plist"), "utf8");
    expect(info).toContain("com.apple.widgetkit-extension");
    expect(widget).toContain("fitlogr://today");
    expect(widget).toContain("SummaryStrip");
    expect(widget).toContain("DynamicIslandExpandedRegion(.bottom)");
    const literals = widget.match(/"([^"\\]|\\.)*"/g) ?? [];
    expect(literals.some((literal) => /goal/i.test(literal))).toBe(false);
    expect(readFileSync(join(mobileRoot, "app/+native-intent.tsx"), "utf8")).toContain("redirectLockScreenPath");
    expect(readFileSync(join(mobileRoot, "app/(tabs)/index.tsx"), "utf8")).toContain("shouldApplyFocusDate");
    expect(readFileSync(join(mobileRoot, "app/(tabs)/settings.tsx"), "utf8")).toContain("Lock Screen Summary");
  });
});
