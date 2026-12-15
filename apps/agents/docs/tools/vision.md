# Calibrated Meal Vision & Scale Geometry Tools

## Tool: get_dinnerware_profiles

Fetch the household's saved **Dinnerware Calibration Profiles** (`households.dinnerwareProfiles`: plate diameters in cm, bowl diameters/depths/capacities, mugs/containers) along with standard physical scale references (`credit_card: 8.56 cm`, `us_quarter: 2.426 cm`, `standard_fork: 19.0 cm`). Always retrieve this before converting plate photo bounding boxes into gram estimates.

## Tool: run_decision_box

Invoke the configured **System-1 Decision AI** lane (TypeSafe Jev or OpenAI Decisions) with `box` localization primitives on a base64 meal photo to obtain normalized `[xMin, yMin, xMax, yMax]` bounding boxes (0..1) for the calibration reference object (plate, fork, ruler, credit card) and each distinct food component on the plate. Downstream geometry converts these boxes into physical area, volume, and grams via `estimateGramsFromBox`.

## Calibration Reference Guide

Typical food densities (`g/cm³`) and shape fill factors for physical volume-to-gram conversion:
- **Leafy salads & raw spinach:** density `0.25 g/cm³`, fill `0.55`
- **Roasted vegetables & broccoli:** density `0.55 g/cm³`, fill `0.60`
- **Cooked rice, quinoa, oats, pasta:** density `0.85 g/cm³`, fill `0.65`
- **Grilled/roasted chicken, turkey, fish, steak:** density `1.05 g/cm³`, fill `0.78`
- **Eggs (scrambled/fried/boiled):** density `0.95 g/cm³`, fill `0.72`
- **Sauces, gravies, yogurt, cottage cheese, soup:** density `1.05 g/cm³`, fill `0.80`
- **Cheese, avocado, nuts, peanut butter:** density `0.95 g/cm³`, fill `0.75`
- **Bread, flatbread, tortillas, pancakes:** density `0.38–0.55 g/cm³`, fill `0.88`
