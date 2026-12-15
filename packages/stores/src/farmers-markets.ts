export interface FarmersMarketSummary {
  name: string
  address: string
  distanceMiles?: number
  season?: string
  website?: string
}

/** Seasonal Midwest/US produce calendar helper so meal plans prioritize peak-flavor, low-cost local produce. */
export function getSeasonalProduceForMonth(month1to12: number): string[] {
  if (month1to12 >= 3 && month1to12 <= 5) {
    return ['asparagus', 'spinach', 'radishes', 'rhubarb', 'strawberries', 'green onions', 'lettuce']
  }
  if (month1to12 >= 6 && month1to12 <= 8) {
    return ['blueberries', 'strawberries', 'peaches', 'sweet corn', 'tomatoes', 'zucchini', 'bell peppers', 'green beans', 'cucumbers']
  }
  if (month1to12 >= 9 && month1to12 <= 11) {
    return ['apples', 'butternut squash', 'acorn squash', 'sweet potatoes', 'brussels sprouts', 'broccoli', 'cauliflower', 'pears', 'pumpkin']
  }
  return ['kale', 'cabbage', 'carrots', 'potatoes', 'winter squash', 'onions', 'citrus', 'storage apples']
}
