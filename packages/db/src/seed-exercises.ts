export type ExerciseCategory =
  | 'strength'
  | 'cardio'
  | 'mobility'
  | 'sports'
  | 'walk'
  | 'hiit'
  | 'play'

export interface ExerciseSeedRow {
  slug: string
  name: string
  category: ExerciseCategory
  muscleGroup: string
  equipment: string
  metValue: number
  isBodyweight: boolean
  kidFriendly: boolean
  instructions: string
}

export const SEED_EXERCISE_CATALOG: readonly ExerciseSeedRow[] = [
  // Strength
  { slug: 'barbell-back-squat', name: 'Barbell Back Squat', category: 'strength', muscleGroup: 'quads_glutes', equipment: 'barbell', metValue: 6.0, isBodyweight: false, kidFriendly: false, instructions: 'Brace core, sit hips back cleanly, drive through midfoot.' },
  { slug: 'barbell-bench-press', name: 'Barbell Bench Press', category: 'strength', muscleGroup: 'chest_triceps', equipment: 'barbell', metValue: 5.0, isBodyweight: false, kidFriendly: false, instructions: 'Set shoulder blades down and back, lower bar with control to mid-chest, press up smoothly.' },
  { slug: 'barbell-deadlift', name: 'Deadlift', category: 'strength', muscleGroup: 'posterior_chain', equipment: 'barbell', metValue: 6.0, isBodyweight: false, kidFriendly: false, instructions: 'Neutral spine, push the floor away while keeping bar close to shins.' },
  { slug: 'overhead-press', name: 'Overhead Shoulder Press', category: 'strength', muscleGroup: 'shoulders_triceps', equipment: 'barbell', metValue: 5.0, isBodyweight: false, kidFriendly: false, instructions: 'Squeeze glutes and brace abs, press bar vertically overhead without arching lower back.' },
  { slug: 'dumbbell-goblet-squat', name: 'Goblet Squat', category: 'strength', muscleGroup: 'quads_glutes', equipment: 'dumbbell', metValue: 5.5, isBodyweight: false, kidFriendly: true, instructions: 'Hold weight at chest height, keep torso tall, descend smoothly.' },
  { slug: 'dumbbell-row', name: 'One-Arm Dumbbell Row', category: 'strength', muscleGroup: 'back_biceps', equipment: 'dumbbell', metValue: 5.0, isBodyweight: false, kidFriendly: true, instructions: 'Pull elbow toward hip while keeping shoulders level and core braced.' },
  { slug: 'dumbbell-rdl', name: 'Romanian Deadlift (DB)', category: 'strength', muscleGroup: 'hamstrings_glutes', equipment: 'dumbbell', metValue: 5.0, isBodyweight: false, kidFriendly: false, instructions: 'Soft knees, hinge hips straight back until hamstrings stretch, drive hips forward.' },
  { slug: 'push-up', name: 'Push-Ups', category: 'strength', muscleGroup: 'chest_triceps', equipment: 'bodyweight', metValue: 4.5, isBodyweight: true, kidFriendly: true, instructions: 'Hands shoulder-width, straight plank line, chest taps floor or incline target.' },
  { slug: 'pull-up', name: 'Pull-Ups / Assisted Pull-Ups', category: 'strength', muscleGroup: 'back_biceps', equipment: 'pullup_bar', metValue: 6.5, isBodyweight: true, kidFriendly: true, instructions: 'Pull chest toward bar while depressing shoulder blades.' },
  { slug: 'bodyweight-squat', name: 'Air Squats', category: 'strength', muscleGroup: 'legs', equipment: 'bodyweight', metValue: 5.0, isBodyweight: true, kidFriendly: true, instructions: 'Feet shoulder-width apart, sit back smoothly and stand tall.' },
  { slug: 'walking-lunges', name: 'Walking Lunges', category: 'strength', muscleGroup: 'legs_glutes', equipment: 'bodyweight', metValue: 5.0, isBodyweight: true, kidFriendly: true, instructions: 'Step forward with balanced knee alignment and drive smoothly through front heel.' },
  { slug: 'plank-hold', name: 'Forearm Plank Hold', category: 'strength', muscleGroup: 'core', equipment: 'bodyweight', metValue: 3.8, isBodyweight: true, kidFriendly: true, instructions: 'Brace ribs toward pelvis and breathe steadily with level hips.' },
  { slug: 'kettlebell-swing', name: 'Kettlebell Swings', category: 'strength', muscleGroup: 'posterior_chain', equipment: 'kettlebell', metValue: 7.0, isBodyweight: false, kidFriendly: false, instructions: 'Crisp hip snap floats bell to chest height with relaxed arms.' },
  { slug: 'glute-bridge', name: 'Glute Bridges', category: 'strength', muscleGroup: 'glutes_core', equipment: 'bodyweight', metValue: 3.8, isBodyweight: true, kidFriendly: true, instructions: 'Drive through heels, squeeze glutes at top without flaring ribs.' },
  { slug: 'calf-raise', name: 'Standing Calf Raises', category: 'strength', muscleGroup: 'calves', equipment: 'bodyweight', metValue: 3.5, isBodyweight: true, kidFriendly: true, instructions: 'Full slow stretch at bottom, pause cleanly on balls of feet.' },

  // Walking & Cardio
  { slug: 'brisk-walk', name: 'Brisk Walk', category: 'walk', muscleGroup: 'full_body', equipment: 'none', metValue: 3.8, isBodyweight: true, kidFriendly: true, instructions: 'Steady rhythmic pace outdoors or on a treadmill.' },
  { slug: 'family-evening-walk', name: 'Family Stroll / Dog Walk', category: 'walk', muscleGroup: 'full_body', equipment: 'none', metValue: 3.0, isBodyweight: true, kidFriendly: true, instructions: 'Relaxed post-meal neighborhood walk together.' },
  { slug: 'incline-treadmill-walk', name: 'Incline Treadmill Walk', category: 'walk', muscleGroup: 'legs_cardio', equipment: 'treadmill', metValue: 5.5, isBodyweight: true, kidFriendly: false, instructions: 'Moderate pace at 6–12% grade without hanging onto handrails.' },
  { slug: 'hike-trail', name: 'Trail Hike', category: 'walk', muscleGroup: 'legs_cardio', equipment: 'none', metValue: 6.0, isBodyweight: true, kidFriendly: true, instructions: 'Nature trail walk with rolling elevation.' },
  { slug: 'easy-jog-run', name: 'Easy Run / Jog', category: 'cardio', muscleGroup: 'cardio_legs', equipment: 'none', metValue: 8.3, isBodyweight: true, kidFriendly: true, instructions: 'Conversational aerobic pace with light midfoot landing.' },
  { slug: 'tempo-run', name: 'Tempo Run', category: 'cardio', muscleGroup: 'cardio_legs', equipment: 'none', metValue: 10.5, isBodyweight: true, kidFriendly: false, instructions: 'Comfortably hard sustained running effort.' },
  { slug: 'outdoor-cycling', name: 'Bike Ride (Outdoor)', category: 'cardio', muscleGroup: 'legs_cardio', equipment: 'bike', metValue: 7.5, isBodyweight: false, kidFriendly: true, instructions: 'Smooth cadence outdoor ride on path or road.' },
  { slug: 'stationary-bike', name: 'Stationary Cycling (Zone 2)', category: 'cardio', muscleGroup: 'legs_cardio', equipment: 'bike', metValue: 6.8, isBodyweight: false, kidFriendly: true, instructions: 'Steady aerobic spin at conversational nasal breathing effort.' },
  { slug: 'rowing-machine', name: 'Rowing Ergometer', category: 'cardio', muscleGroup: 'full_body', equipment: 'rower', metValue: 7.0, isBodyweight: false, kidFriendly: true, instructions: 'Drive legs first, lean slightly, finish pull to lower ribs.' },
  { slug: 'swimming-laps', name: 'Lap Swimming', category: 'cardio', muscleGroup: 'full_body', equipment: 'pool', metValue: 7.0, isBodyweight: true, kidFriendly: true, instructions: 'Steady freestyle or kickboard laps.' },
  { slug: 'jump-rope', name: 'Jump Rope', category: 'cardio', muscleGroup: 'full_body', equipment: 'jump_rope', metValue: 10.0, isBodyweight: true, kidFriendly: true, instructions: 'Light rebounds on balls of feet with relaxed wrists.' },
  { slug: 'stair-climber', name: 'Stair Climber', category: 'cardio', muscleGroup: 'legs_glutes', equipment: 'machine', metValue: 8.0, isBodyweight: true, kidFriendly: false, instructions: 'Steady upright climb stepping cleanly through heels.' },

  // HIIT
  { slug: 'jumping-jacks', name: 'Jumping Jacks', category: 'hiit', muscleGroup: 'full_body', equipment: 'bodyweight', metValue: 8.0, isBodyweight: true, kidFriendly: true, instructions: 'Light rhythmic arms overhead and soft knee landings.' },
  { slug: 'burpees', name: 'Burpees / Step-Back Burpees', category: 'hiit', muscleGroup: 'full_body', equipment: 'bodyweight', metValue: 8.5, isBodyweight: true, kidFriendly: true, instructions: 'Step or hop back smoothly to plank, stand and clap.' },
  { slug: 'mountain-climbers', name: 'Mountain Climbers', category: 'hiit', muscleGroup: 'core_cardio', equipment: 'bodyweight', metValue: 8.0, isBodyweight: true, kidFriendly: true, instructions: 'Keep hips level in high plank while driving knees cleanly forward.' },
  { slug: 'circuit-hiit-15', name: 'Quick 15m Bodyweight Circuit', category: 'hiit', muscleGroup: 'full_body', equipment: 'bodyweight', metValue: 7.8, isBodyweight: true, kidFriendly: true, instructions: 'Alternate 40s work / 20s rest across squats, push-ups, and plank jacks.' },

  // Mobility & Recovery
  { slug: 'morning-yoga-flow', name: 'Morning Yoga / Flow', category: 'mobility', muscleGroup: 'full_body', equipment: 'mat', metValue: 3.0, isBodyweight: true, kidFriendly: true, instructions: 'Slow cat-cow, downward dog, lunges, and deep nasal breathing.' },
  { slug: 'hip-shoulder-mobility', name: 'Desk & Hip Mobility Reset', category: 'mobility', muscleGroup: 'hips_thoracic', equipment: 'mat', metValue: 2.5, isBodyweight: true, kidFriendly: true, instructions: '90/90 hip switches, thoracic rotations, and world’s greatest stretch.' },
  { slug: 'evening-stretch', name: 'Evening Decompress Stretch', category: 'mobility', muscleGroup: 'full_body', equipment: 'mat', metValue: 2.3, isBodyweight: true, kidFriendly: true, instructions: 'Gentle hamstring, chest, and lower-back stretches before bed.' },
  { slug: 'foam-rolling', name: 'Foam Rolling Recovery', category: 'mobility', muscleGroup: 'full_body', equipment: 'foam_roller', metValue: 2.3, isBodyweight: true, kidFriendly: true, instructions: 'Slow passes over quads, glutes, lats, and upper back.' },

  // Sports & Kid-Friendly Active Play
  { slug: 'basketball-pickup', name: 'Basketball / Shootaround', category: 'sports', muscleGroup: 'full_body', equipment: 'ball', metValue: 6.5, isBodyweight: true, kidFriendly: true, instructions: 'Court drills, shooting, or friendly pickup game.' },
  { slug: 'soccer-practice', name: 'Soccer Practice / Scrimmage', category: 'sports', muscleGroup: 'legs_cardio', equipment: 'ball', metValue: 7.0, isBodyweight: true, kidFriendly: true, instructions: 'Dribbling, passing, sprints, and scrimmage.' },
  { slug: 'tennis-pickleball', name: 'Pickleball / Tennis', category: 'sports', muscleGroup: 'full_body', equipment: 'racket', metValue: 5.8, isBodyweight: false, kidFriendly: true, instructions: 'Singles or doubles court rally.' },
  { slug: 'playground-tag', name: 'Active Play / Playground / Tag', category: 'play', muscleGroup: 'full_body', equipment: 'none', metValue: 5.5, isBodyweight: true, kidFriendly: true, instructions: 'Climbing, running games, monkey bars, and backyard play.' },
  { slug: 'dance-party', name: 'Living Room Dance Party', category: 'play', muscleGroup: 'full_body', equipment: 'none', metValue: 5.0, isBodyweight: true, kidFriendly: true, instructions: 'Put on favorite upbeat songs and move together!' },
  { slug: 'scooter-skate', name: 'Scooter / Skateboard Cruise', category: 'play', muscleGroup: 'legs_balance', equipment: 'scooter', metValue: 5.0, isBodyweight: false, kidFriendly: true, instructions: 'Balance and outdoor cruising with helmet.' },
]
