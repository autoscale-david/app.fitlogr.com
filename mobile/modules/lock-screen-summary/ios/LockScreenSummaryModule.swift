import ActivityKit
import ExpoModulesCore
import UIKit

public class LockScreenSummaryModule: Module {
  public func definition() -> ModuleDefinition {
    Name("LockScreenSummary")

    Function("isSupported") { () -> Bool in
      if #available(iOS 16.2, *) {
        return true
      }
      return false
    }

    AsyncFunction("areActivitiesEnabled") { () async -> Bool in
      guard #available(iOS 16.2, *) else { return false }
      return await MainActor.run {
        ActivityAuthorizationInfo().areActivitiesEnabled
      }
    }

    AsyncFunction("startOrUpdate") { (payload: [String: Any]) async -> String in
      guard #available(iOS 16.2, *) else { return "unsupported" }
      return await LockScreenSummaryModule.apply(payload)
    }

    AsyncFunction("endAll") { () async in
      guard #available(iOS 16.2, *) else { return }
      await LockScreenSummaryModule.endAll()
    }
  }

  @available(iOS 16.2, *)
  @MainActor
  private static func apply(_ payload: [String: Any]) async -> String {
    guard ActivityAuthorizationInfo().areActivitiesEnabled else {
      await endAll()
      return "disabled"
    }
    let dateISO = stringValue(payload["dateISO"])
    guard dateISO.count == 10 else { return "error" }
    let content = contentState(payload)
    let foreground = UIApplication.shared.applicationState == .active
    let todays = Activity<TodaySummaryAttributes>.activities.filter { $0.attributes.dateISO == dateISO }
    if let current = todays.first {
      await current.update(ActivityContent(state: content, staleDate: nil))
      for activity in Activity<TodaySummaryAttributes>.activities where activity.id != current.id {
        await activity.end(nil, dismissalPolicy: .immediate)
      }
      return "updated"
    }
    await endAll()
    guard foreground else { return "needs_foreground" }
    do {
      _ = try Activity.request(
        attributes: TodaySummaryAttributes(dateISO: dateISO),
        content: ActivityContent(state: content, staleDate: nil),
        pushType: nil
      )
      return "started"
    } catch {
      return "error"
    }
  }

  @available(iOS 16.2, *)
  @MainActor
  private static func endAll() async {
    for activity in Activity<TodaySummaryAttributes>.activities {
      await activity.end(nil, dismissalPolicy: .immediate)
    }
  }
}

private func contentState(_ payload: [String: Any]) -> TodaySummaryAttributes.ContentState {
  let status = stringValue(payload["status"])
  return TodaySummaryAttributes.ContentState(
    caloriesRemaining: numberValue(payload["caloriesRemaining"]),
    percentUsed: numberValue(payload["percentUsed"]),
    status: status == "off" || status == "way_off" || status == "on_target" ? status : "on_target",
    eatenKcal: numberValue(payload["eatenKcal"]),
    burnedKcal: numberValue(payload["burnedKcal"]),
    proteinG: numberValue(payload["proteinG"]),
    proteinGoalG: numberValue(payload["proteinGoalG"]),
    carbsG: numberValue(payload["carbsG"]),
    carbsGoalG: numberValue(payload["carbsGoalG"]),
    fatG: numberValue(payload["fatG"]),
    fatGoalG: numberValue(payload["fatGoalG"])
  )
}

private func numberValue(_ value: Any?) -> Double {
  if let value = value as? Double { return value }
  if let value = value as? Int { return Double(value) }
  if let value = value as? NSNumber { return value.doubleValue }
  return 0
}

private func stringValue(_ value: Any?) -> String {
  if let value = value as? String { return value }
  return ""
}
