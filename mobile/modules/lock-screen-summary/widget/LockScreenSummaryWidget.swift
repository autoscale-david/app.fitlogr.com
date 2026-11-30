import ActivityKit
import SwiftUI
import WidgetKit

private let lockScreenURL = URL(string: "fitlogr://today")

@main
struct LockScreenSummaryBundle: WidgetBundle {
  var body: some Widget {
    LockScreenSummaryLiveActivity()
  }
}

struct LockScreenSummaryLiveActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: TodaySummaryAttributes.self) { context in
      SummaryStrip(state: context.state)
        .activityBackgroundTint(Color(red: 20 / 255, green: 20 / 255, blue: 22 / 255).opacity(0.94))
        .activitySystemActionForegroundColor(.white)
        .widgetURL(lockScreenURL)
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.bottom) {
          SummaryStrip(state: context.state, ringSize: 46)
        }
      } compactLeading: {
        AdherenceRing(percent: context.state.percentUsed, status: context.state.status, size: 22, showsLabel: false)
      } compactTrailing: {
        Text(compactRemaining(context.state))
          .font(.system(size: 12, weight: .semibold))
          .foregroundStyle(.white)
          .lineLimit(1)
          .minimumScaleFactor(0.6)
      } minimal: {
        AdherenceRing(percent: context.state.percentUsed, status: context.state.status, size: 18, showsLabel: false)
      }
      .widgetURL(lockScreenURL)
      .keylineTint(adherenceColor(context.state.status))
    }
  }
}

private struct SummaryStrip: View {
  var state: TodaySummaryAttributes.ContentState
  var ringSize: CGFloat = 52

  var body: some View {
    HStack(alignment: .center, spacing: 10) {
      AdherenceRing(percent: state.percentUsed, status: state.status, size: ringSize, showsLabel: true)
      CalorieSummary(state: state)
      Spacer(minLength: 8)
      MacroStack(state: state)
    }
    .padding(.horizontal, 12)
    .frame(maxWidth: .infinity)
    .frame(height: 76)
  }
}

private struct AdherenceRing: View {
  var percent: Double
  var status: String
  var size: CGFloat
  var showsLabel: Bool

  var body: some View {
    let color = adherenceColor(status)
    let clamped = min(max(percent / 100, 0), 1)
    let line = max(3, size * 0.1)
    ZStack {
      Circle()
        .stroke(color.opacity(0.25), lineWidth: line)
      Circle()
        .trim(from: 0, to: clamped)
        .stroke(color.opacity(0.55), style: StrokeStyle(lineWidth: line + 2, lineCap: .round))
        .blur(radius: max(1, size * 0.04))
        .rotationEffect(.degrees(-90))
      Circle()
        .trim(from: 0, to: clamped)
        .stroke(color, style: StrokeStyle(lineWidth: line, lineCap: .round))
        .rotationEffect(.degrees(-90))
      if showsLabel {
        Text("\(Int(percent.rounded()))%")
          .font(.system(size: max(8, size * 0.28), weight: .bold))
          .foregroundStyle(.white)
          .minimumScaleFactor(0.5)
          .lineLimit(1)
      }
    }
    .frame(width: size, height: size)
  }
}

private struct CalorieSummary: View {
  var state: TodaySummaryAttributes.ContentState

  var body: some View {
    let over = state.caloriesRemaining < 0
    let color = over ? adherenceColor(state.status) : Color.white
    VStack(alignment: .leading, spacing: 1) {
      HStack(alignment: .firstTextBaseline, spacing: 4) {
        Text(grouped(abs(state.caloriesRemaining)))
          .font(.system(size: 22, weight: .bold))
          .foregroundStyle(color)
          .lineLimit(1)
          .minimumScaleFactor(0.6)
        Text(over ? "kcal over" : "kcal left")
          .font(.system(size: 14, weight: .semibold))
          .foregroundStyle(over ? color : Color.white.opacity(0.92))
          .lineLimit(1)
      }
      Text(detailLine(state))
        .font(.system(size: 12, weight: .medium))
        .foregroundStyle(Color(red: 154 / 255, green: 160 / 255, blue: 166 / 255))
        .lineLimit(1)
        .minimumScaleFactor(0.7)
    }
  }
}

private struct MacroStack: View {
  var state: TodaySummaryAttributes.ContentState

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      MacroRow(letter: "P", grams: state.proteinG, allowance: state.proteinGoalG, color: Color(red: 91 / 255, green: 140 / 255, blue: 1))
      MacroRow(letter: "C", grams: state.carbsG, allowance: state.carbsGoalG, color: Color(red: 230 / 255, green: 179 / 255, blue: 77 / 255))
      MacroRow(letter: "F", grams: state.fatG, allowance: state.fatGoalG, color: Color(red: 225 / 255, green: 93 / 255, blue: 104 / 255))
    }
    .frame(width: 112, alignment: .leading)
  }
}

private struct MacroRow: View {
  var letter: String
  var grams: Double
  var allowance: Double
  var color: Color

  var body: some View {
    let ratio = allowance > 0 ? min(max(grams / allowance, 0), 1) : 0
    HStack(spacing: 4) {
      Text(letter)
        .font(.system(size: 11, weight: .bold))
        .foregroundStyle(color)
        .frame(width: 10, alignment: .leading)
      Text("\(Int(grams.rounded()))g")
        .font(.system(size: 11, weight: .semibold))
        .foregroundStyle(.white)
        .frame(width: 34, alignment: .leading)
        .lineLimit(1)
        .minimumScaleFactor(0.7)
      ZStack(alignment: .leading) {
        Capsule().fill(Color.white.opacity(0.16))
        Capsule().fill(color).frame(width: 36 * ratio)
      }
      .frame(width: 36, height: 3)
    }
  }
}

private func adherenceColor(_ status: String) -> Color {
  switch status {
  case "way_off":
    return Color(red: 229 / 255, green: 83 / 255, blue: 75 / 255)
  case "off":
    return Color(red: 240 / 255, green: 193 / 255, blue: 74 / 255)
  default:
    return Color(red: 61 / 255, green: 222 / 255, blue: 134 / 255)
  }
}

private func grouped(_ value: Double) -> String {
  let rounded = Int(value.rounded())
  let sign = rounded < 0 ? "-" : ""
  let digits = String(abs(rounded))
  var out = ""
  for (index, character) in digits.enumerated() {
    if index > 0 && (digits.count - index) % 3 == 0 {
      out.append(",")
    }
    out.append(character)
  }
  return sign + out
}

private func detailLine(_ state: TodaySummaryAttributes.ContentState) -> String {
  let burned = Int(state.burnedKcal.rounded())
  let burnedText = burned < 0 ? grouped(Double(burned)) : "+\(grouped(Double(burned)))"
  return "\(grouped(state.eatenKcal)) eaten · \(burnedText) burned"
}

private func compactRemaining(_ state: TodaySummaryAttributes.ContentState) -> String {
  let over = state.caloriesRemaining < 0
  let amount = grouped(abs(state.caloriesRemaining))
  return over ? "\(amount) over" : "\(amount) left"
}
