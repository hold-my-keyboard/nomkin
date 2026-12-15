import { z } from 'zod'

export const DinnerwareProfileSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(['dinner_plate', 'salad_plate', 'bowl', 'mug', 'glass', 'container']),
  diameterCm: z.number().positive(),
  innerWellDiameterCm: z.number().positive().optional(),
  depthCm: z.number().positive().optional(),
  capacityMl: z.number().positive().optional(),
  notes: z.string().optional(),
})

export type DinnerwareProfile = z.infer<typeof DinnerwareProfileSchema>

export const ScaleReferenceKindSchema = z.enum([
  'dinnerware',
  'credit_card',
  'us_quarter',
  'standard_fork',
  'ruler_cm',
  'ruler_in',
  'kitchen_scale_readout',
  'none',
])

export type ScaleReferenceKind = z.infer<typeof ScaleReferenceKindSchema>

/** Known physical reference lengths in centimeters for calibrated photo-to-gram estimation. */
export const KNOWN_REFERENCE_CM: Record<Exclude<ScaleReferenceKind, 'dinnerware' | 'ruler_cm' | 'ruler_in' | 'kitchen_scale_readout' | 'none'>, number> = {
  credit_card: 8.56,
  us_quarter: 2.426,
  standard_fork: 19.0,
}

export interface NormalizedBox {
  /** Normalized 0..1 coordinates (compatible with System-1 `box` primitives and VLM detections). */
  xMin: number
  yMin: number
  xMax: number
  yMax: number
}

export interface PortionVolumeEstimate {
  footprintAreaCm2: number
  estimatedVolumeCm3: number
  estimatedGrams: number
  confidence: 'high' | 'medium' | 'low'
}

/**
 * Estimates physical food weight in grams from a normalized image bounding box,
 * a known physical reference box (saved plate diameter, fork, ruler, or credit card),
 * estimated food height in cm, fill factor (ellipsoid vs flat slab), and food density (g/cm3).
 */
export function estimateGramsFromBox(params: {
  foodBox: NormalizedBox
  referenceBox: NormalizedBox
  referenceWidthCm: number
  imageAspectRatio?: number
  estimatedHeightCm: number
  /** 0.55 for mounded/piled foods, 0.78 for circular/oval cuts, 0.9 for flat slabs */
  shapeFillFactor?: number
  /** Typical densities: leafy greens ~0.25, cooked rice ~0.85, cooked chicken ~1.05, sauce ~1.05 */
  densityGPerCm3: number
}): PortionVolumeEstimate {
  const aspect = params.imageAspectRatio ?? 4 / 3
  const refWidthNorm = Math.max(0.01, params.referenceBox.xMax - params.referenceBox.xMin)
  const cmPerNormX = params.referenceWidthCm / refWidthNorm
  const cmPerNormY = cmPerNormX / aspect

  const foodWidthCm = Math.max(0.5, (params.foodBox.xMax - params.foodBox.xMin) * cmPerNormX)
  const foodDepthCm = Math.max(0.5, (params.foodBox.yMax - params.foodBox.yMin) * cmPerNormY)
  const fill = params.shapeFillFactor ?? 0.72

  const footprintAreaCm2 = foodWidthCm * foodDepthCm * fill
  const estimatedVolumeCm3 = footprintAreaCm2 * Math.max(0.3, params.estimatedHeightCm)
  const estimatedGrams = Math.max(1, Math.round(estimatedVolumeCm3 * params.densityGPerCm3))

  const confidence: PortionVolumeEstimate['confidence'] =
    refWidthNorm >= 0.12 && foodWidthCm <= 35 ? 'high' : refWidthNorm >= 0.05 ? 'medium' : 'low'

  return {
    footprintAreaCm2: Math.round(footprintAreaCm2 * 10) / 10,
    estimatedVolumeCm3: Math.round(estimatedVolumeCm3 * 10) / 10,
    estimatedGrams,
    confidence,
  }
}

export function inchesToCm(inches: number): number {
  return Math.round(inches * 2.54 * 100) / 100
}

export function ozToGrams(oz: number): number {
  return Math.round(oz * 28.3495 * 10) / 10
}
