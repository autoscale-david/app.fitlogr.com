import ActivityKit
import Foundation

/// Compiled by the app module and the widget extension so ActivityKit uses one definition.
public struct TodaySummaryAttributes: ActivityAttributes {
  public struct ContentState: Codable, Hashable {
    public var caloriesRemaining: Double
    public var percentUsed: Double
    public var status: String
    public var eatenKcal: Double
    public var burnedKcal: Double
    public var proteinG: Double
    public var proteinGoalG: Double
    public var carbsG: Double
    public var carbsGoalG: Double
    public var fatG: Double
    public var fatGoalG: Double

    public init(
      caloriesRemaining: Double,
      percentUsed: Double,
      status: String,
      eatenKcal: Double,
      burnedKcal: Double,
      proteinG: Double,
      proteinGoalG: Double,
      carbsG: Double,
      carbsGoalG: Double,
      fatG: Double,
      fatGoalG: Double
    ) {
      self.caloriesRemaining = caloriesRemaining
      self.percentUsed = percentUsed
      self.status = status
      self.eatenKcal = eatenKcal
      self.burnedKcal = burnedKcal
      self.proteinG = proteinG
      self.proteinGoalG = proteinGoalG
      self.carbsG = carbsG
      self.carbsGoalG = carbsGoalG
      self.fatG = fatG
      self.fatGoalG = fatGoalG
    }
  }

  public var dateISO: String

  public init(dateISO: String) {
    self.dateISO = dateISO
  }
}
