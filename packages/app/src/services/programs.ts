import { z } from 'zod/v4';
import { ProgramPresetId, type ProgramPreset } from '@cadence/contracts';
import type { UserTx } from '@cadence/db';
import type { ActorContext } from '../core';
import { Errors } from '../errors';
import { createTemplate, TemplateInput } from './training';

export type { ProgramPreset } from '@cadence/contracts';

type Day = ProgramPreset['days'][number];
type Plan = Day['planned_exercises'][number];

function lift(exercise_name: string, sets: number, reps: [number, number], target_rir: number, rest_s: number, notes: string, superset_group?: string): Plan {
  return {
    exercise_name, sets, reps_min: reps[0], reps_max: reps[1], target_rir, rest_s, notes,
    ...(reps[0] < reps[1] ? { progression_rule: { type: 'double_progression' } } : {}),
    ...(superset_group ? { superset_group } : {}),
  };
}

function timed(exercise_name: string, sets: number, duration_s: number, rest_s: number, notes: string, superset_group?: string): Plan {
  return { exercise_name, sets, reps_min: null, reps_max: null, duration_s, target_rir: null, rest_s, notes, ...(superset_group ? { superset_group } : {}) };
}

function day(name: string, focus: string, day_offset: number, estimated_duration_min: number, planned_exercises: Plan[]): Day {
  return { name, focus, day_offset, estimated_duration_min, planned_exercises };
}

function preset(input: Omit<ProgramPreset, 'days_per_week' | 'cycle_span_days' | 'schedule_mode' | 'drift_policy'>): ProgramPreset {
  return {
    ...input, days_per_week: input.days.length, cycle_span_days: 7,
    schedule_mode: 'rotating_cycle', drift_policy: 'sequence_preserving',
  };
}

export const PROGRAM_PRESETS: readonly ProgramPreset[] = [
  preset({
    id: 'upper_lower_4', name: 'Upper / Lower Hypertrophy',
    tagline: 'Train each half twice a week with room to recover.',
    description: 'Alternate upper and lower sessions, starting each with a compound lift. Add reps within the range before increasing the load. Keep the last set within the prescribed reps in reserve.',
    category: 'hypertrophy', goal: 'Build muscle across the upper and lower body', level: 'intermediate',
    equipment: ['barbell', 'rack', 'bench', 'dumbbells', 'cable', 'machines', 'pull-up bar'],
    days: [
      day('Upper A', 'Horizontal press and pull', 0, 60, [
        lift('Barbell Bench Press', 4, [6, 8], 2, 150, 'Pause lightly on the chest.'),
        lift('Barbell Bent-Over Row', 4, [6, 10], 2, 120, 'Keep your torso angle steady.'),
        lift('Incline Dumbbell Press', 3, [8, 12], 2, 90, 'Use a low incline.'),
        lift('Lat Pulldown', 3, [10, 12], 2, 90, 'Drive elbows toward your ribs.'),
        lift('Dumbbell Lateral Raise', 3, [12, 18], 2, 60, 'Lower each rep under control.'),
      ]),
      day('Lower A', 'Squat and posterior chain', 1, 60, [
        lift('Barbell Back Squat', 4, [6, 8], 2, 180, 'Use a repeatable depth.'),
        lift('Romanian Deadlift', 3, [8, 10], 2, 120, 'Keep the bar close and stop at a hamstring stretch.'),
        lift('Leg Press', 3, [10, 15], 2, 90, 'Control the bottom position.'),
        lift('Lying Leg Curl', 3, [10, 15], 2, 75, 'Keep hips against the pad.'),
        lift('Standing Calf Raise', 3, [10, 15], 2, 60, 'Pause at the bottom and top.'),
      ]),
      day('Upper B', 'Vertical press and pull', 3, 60, [
        lift('Standing Overhead Press', 4, [6, 8], 2, 150, 'Brace before every rep.'),
        lift('Pull-Up', 4, [5, 8], 2, 120, 'Use a comfortable grip and a controlled lowering.'),
        lift('Dumbbell Bench Press', 3, [8, 12], 2, 90, 'Use a consistent range of motion.'),
        lift('Seated Cable Row', 3, [10, 14], 2, 90, 'Reach forward through the shoulders.'),
        lift('Dumbbell Hammer Curl', 3, [10, 15], 2, 45, 'Keep a neutral grip.', 'arms'),
        lift('Cable Triceps Pushdown', 3, [10, 15], 2, 75, 'Rest after both arm exercises.', 'arms'),
      ]),
      day('Lower B', 'Quads, glutes and trunk', 5, 55, [
        lift('Barbell Front Squat', 3, [6, 10], 2, 150, 'Keep elbows high.'),
        lift('Barbell Hip Thrust', 4, [8, 12], 2, 120, 'Pause at full hip extension.'),
        lift('Bulgarian Split Squat', 3, [8, 12], 2, 90, 'Reps per side.'),
        lift('Seated Calf Raise', 3, [12, 16], 2, 60, 'Let the heels drop under control.'),
        lift('Cable Crunch', 3, [10, 15], 2, 60, 'Curl the ribs toward the pelvis.'),
      ]),
    ],
  }),
  preset({
    id: 'ppl_6', name: 'Push / Pull / Legs (6-Day)',
    tagline: 'Two distinct passes through push, pull and legs.',
    description: 'The A sessions lead with heavier compounds. The B sessions use more moderate loads and higher reps. Track A and B separately so each lift progresses on its own.',
    category: 'hypertrophy', goal: 'Build muscle with six focused sessions', level: 'intermediate',
    equipment: ['barbell', 'rack', 'bench', 'dumbbells', 'cable', 'machines', 'pull-up bar'],
    days: [
      day('Push A', 'Bench press and triceps', 0, 55, [
        lift('Barbell Bench Press', 4, [5, 8], 2, 150, 'Use the same setup each set.'),
        lift('Seated Dumbbell Shoulder Press', 3, [8, 10], 2, 90, 'Keep your ribs down.'),
        lift('Incline Dumbbell Press', 3, [8, 12], 2, 90, 'Use a low incline.'),
        lift('Dumbbell Lateral Raise', 3, [12, 18], 2, 60, 'Lead with your elbows.'),
        lift('Cable Triceps Pushdown', 3, [10, 15], 2, 60, 'Keep upper arms still.'),
      ]),
      day('Pull A', 'Vertical pulling and rows', 1, 55, [
        lift('Pull-Up', 4, [5, 8], 2, 120, 'Start each rep from a controlled hang.'),
        lift('Barbell Bent-Over Row', 4, [6, 10], 2, 120, 'Brace and hold the hinge.'),
        lift('Seated Cable Row', 3, [10, 14], 2, 90, 'Pull to your lower ribs.'),
        lift('Face Pull', 3, [12, 18], 2, 60, 'Pull the rope toward eye level.'),
        lift('Barbell Curl', 3, [8, 12], 2, 60, 'Avoid swinging the bar.'),
      ]),
      day('Legs A', 'Squat emphasis', 2, 60, [
        lift('Barbell Back Squat', 4, [5, 8], 2, 180, 'Brace before descending.'),
        lift('Romanian Deadlift', 3, [8, 10], 2, 120, 'Push hips back with soft knees.'),
        lift('Leg Press', 3, [10, 15], 2, 90, 'Keep your pelvis against the pad.'),
        lift('Lying Leg Curl', 3, [10, 15], 2, 75, 'Lower slowly.'),
        lift('Standing Calf Raise', 3, [10, 15], 2, 60, 'Pause in the stretch.'),
      ]),
      day('Push B', 'Overhead press and chest volume', 3, 55, [
        lift('Standing Overhead Press', 3, [6, 10], 2, 120, 'Finish with the bar over the midfoot.'),
        lift('Dumbbell Bench Press', 4, [8, 12], 2, 90, 'Use an even pace.'),
        lift('Cable Fly', 3, [12, 16], 2, 60, 'Keep a soft bend in your elbows.'),
        lift('Dumbbell Lateral Raise', 3, [14, 20], 2, 60, 'Keep the load light enough to avoid swinging.'),
        lift('Overhead Triceps Extension', 3, [10, 15], 2, 60, 'Use a comfortable elbow angle.'),
      ]),
      day('Pull B', 'Lats, rear delts and arms', 4, 50, [
        lift('Lat Pulldown', 4, [8, 12], 2, 90, 'Avoid leaning far back.'),
        lift('One-Arm Dumbbell Row', 4, [8, 12], 2, 90, 'Reps per side.'),
        lift('Rear Delt Fly', 3, [12, 18], 2, 60, 'Keep your shoulders relaxed.'),
        lift('Dumbbell Hammer Curl', 3, [10, 15], 2, 60, 'Control the lowering.'),
      ]),
      day('Legs B', 'Glute and quad volume', 5, 55, [
        lift('Hack Squat', 4, [8, 12], 2, 120, 'Use a controlled depth.'),
        lift('Barbell Hip Thrust', 4, [8, 12], 2, 120, 'Hold one second at the top.'),
        lift('Bulgarian Split Squat', 3, [10, 12], 2, 90, 'Reps per side.'),
        lift('Leg Extension', 3, [12, 15], 2, 60, 'Keep the return smooth.'),
        lift('Seated Calf Raise', 3, [12, 18], 2, 60, 'Use a full comfortable range.'),
      ]),
    ],
  }),
  preset({
    id: 'full_body_3', name: 'Full Body Foundations',
    tagline: 'Practice the main movement patterns three times a week.',
    description: 'Leave a rest day between sessions. Begin with a load that leaves about three clean reps in reserve. Increase it in small steps after hitting the top of the range on every set.',
    category: 'strength', goal: 'Build a base of full-body strength', level: 'beginner',
    equipment: ['barbell', 'rack', 'bench', 'dumbbells', 'cable'],
    days: [
      day('Full Body A', 'Squat, press and row', 0, 45, [
        lift('Goblet Squat', 3, [8, 10], 3, 90, 'Hold the dumbbell close to your chest.'),
        lift('Dumbbell Bench Press', 3, [8, 10], 3, 90, 'Keep your feet planted.'),
        lift('Seated Cable Row', 3, [8, 12], 3, 75, 'Sit tall and pull without rocking.'),
        timed('Plank', 3, 25, 45, 'Stop while you can hold a straight line.'),
      ]),
      day('Full Body B', 'Hinge, shoulders and lats', 2, 45, [
        lift('Romanian Deadlift', 3, [8, 10], 3, 120, 'Stop when hamstrings limit the hinge.'),
        lift('Seated Dumbbell Shoulder Press', 3, [8, 10], 3, 90, 'Keep your back supported.'),
        lift('Lat Pulldown', 3, [8, 12], 3, 75, 'Bring elbows down smoothly.'),
        lift('Dumbbell Step-Up', 2, [8, 10], 3, 75, 'Reps per side. Use a low, stable step.'),
      ]),
      day('Full Body C', 'Squat, chest and upper back', 4, 50, [
        lift('Barbell Back Squat', 3, [6, 8], 3, 120, 'Start with the empty bar if needed.'),
        lift('Incline Dumbbell Press', 3, [8, 12], 3, 90, 'Use a low incline.'),
        lift('One-Arm Dumbbell Row', 3, [8, 12], 3, 75, 'Reps per side. Brace with your free hand.'),
        timed("Farmer's Carry", 3, 30, 75, 'Walk tall with a dumbbell in each hand.'),
      ]),
    ],
  }),
  preset({
    id: 'ppl_ul_5', name: '5-Day Powerbuilding (UL + PPL)',
    tagline: 'Heavy upper and lower days plus three muscle-focused sessions.',
    description: 'Build strength on the first two sessions and use the later sessions for higher-rep work. Progress the heavy sets and the hypertrophy ranges independently.',
    category: 'hypertrophy', goal: 'Improve compound strength and build muscle', level: 'intermediate',
    equipment: ['barbell', 'rack', 'bench', 'dumbbells', 'cable', 'machines', 'pull-up bar'],
    days: [
      day('Upper Power', 'Heavy press and pull', 0, 65, [
        lift('Barbell Bench Press', 4, [4, 6], 2, 180, 'Keep the bar path consistent.'),
        lift('Barbell Bent-Over Row', 4, [5, 7], 2, 150, 'Hold your torso angle.'),
        lift('Standing Overhead Press', 3, [5, 8], 2, 120, 'Brace before each rep.'),
        lift('Pull-Up', 3, [5, 8], 2, 120, 'Stop before grip or range gives out.'),
      ]),
      day('Lower Power', 'Heavy squat and hinge', 1, 65, [
        lift('Barbell Back Squat', 4, [4, 6], 2, 180, 'Choose a depth you can repeat.'),
        lift('Conventional Deadlift', 3, [3, 5], 3, 180, 'Reset between reps.'),
        lift('Leg Press', 3, [8, 12], 2, 90, 'Keep steady pressure through the whole foot.'),
        lift('Cable Crunch', 3, [10, 15], 2, 60, 'Curl through the trunk.'),
      ]),
      day('Push Hypertrophy', 'Chest, shoulders and triceps', 3, 55, [
        lift('Incline Dumbbell Press', 4, [8, 12], 2, 90, 'Use a low incline and a controlled descent.'),
        lift('Machine Chest Press', 3, [10, 15], 2, 90, 'Adjust the seat to chest height.'),
        lift('Dumbbell Lateral Raise', 3, [12, 20], 2, 60, 'Lead with elbows.'),
        lift('Cable Triceps Pushdown', 3, [10, 15], 2, 60, 'Keep elbows at your sides.'),
      ]),
      day('Pull Hypertrophy', 'Lats, upper back and biceps', 4, 55, [
        lift('Lat Pulldown', 4, [8, 12], 2, 90, 'Pull toward the top of the chest.'),
        lift('One-Arm Dumbbell Row', 3, [10, 14], 2, 90, 'Reps per side.'),
        lift('Face Pull', 3, [12, 18], 2, 60, 'Use a light, controlled load.'),
        lift('Dumbbell Hammer Curl', 3, [10, 15], 2, 60, 'Keep the grip neutral.'),
      ]),
      day('Legs Hypertrophy', 'Quads, glutes and calves', 5, 60, [
        lift('Hack Squat', 4, [8, 12], 2, 120, 'Keep even foot pressure.'),
        lift('Barbell Hip Thrust', 3, [10, 15], 2, 90, 'Pause briefly at the top.'),
        lift('Lying Leg Curl', 3, [12, 15], 2, 75, 'Keep hips settled on the pad.'),
        lift('Leg Extension', 3, [12, 16], 2, 60, 'Use a controlled return.'),
        lift('Seated Calf Raise', 3, [12, 18], 2, 60, 'Pause in the lowered position.'),
      ]),
    ],
  }),
  preset({
    id: 'strength_5x5', name: 'Linear Strength (5x5)',
    tagline: 'Three weekly sessions built around sets of five.',
    description: 'Practice the squat, press and pull across three nonconsecutive sessions. Begin with several reps in reserve. Add the smallest available increment the next time you repeat a lift after completing every planned rep with steady form.',
    category: 'strength', goal: 'Progress the main barbell lifts', level: 'beginner',
    equipment: ['barbell', 'rack', 'bench'],
    days: [
      day('Workout A', 'Squat, bench and barbell row', 0, 60, [
        lift('Barbell Back Squat', 5, [5, 5], 3, 150, 'Ramp up with lighter warm-up sets.'),
        lift('Barbell Bench Press', 5, [5, 5], 3, 150, 'Use safeties or a spotter.'),
        lift('Barbell Bent-Over Row', 5, [5, 5], 3, 120, 'Hold the same torso angle throughout.'),
        timed('Plank', 2, 25, 45, 'Keep a neutral spine.'),
      ]),
      day('Workout B', 'Squat, overhead press and deadlift', 2, 55, [
        lift('Barbell Back Squat', 5, [5, 5], 3, 150, 'Repeat your usual stance and depth.'),
        lift('Standing Overhead Press', 5, [5, 5], 3, 150, 'Brace through the whole rep.'),
        lift('Conventional Deadlift', 1, [5, 5], 3, 180, 'Use one working set after warm-ups. Reset each rep.'),
        timed('Plank', 2, 30, 45, 'Breathe steadily.'),
      ]),
      day('Workout A2', 'Squat, bench and barbell row', 4, 60, [
        lift('Barbell Back Squat', 5, [5, 5], 3, 150, 'Keep the bar speed consistent.'),
        lift('Barbell Bench Press', 5, [5, 5], 3, 150, 'Add load only after completing all five sets cleanly.'),
        lift('Barbell Bent-Over Row', 5, [5, 5], 3, 120, 'Pull to the same spot each rep.'),
        timed('Plank', 2, 30, 45, 'End the hold when you lose position.'),
      ]),
    ],
  }),
  preset({
    id: 'glute_lower_4', name: 'Glutes & Lower Focus',
    tagline: 'Two lower-body days supported by two shorter upper sessions.',
    description: 'Train the glutes through thrusts, hinges and single-leg work, with a separate quad-focused day. Keep the upper-body sessions balanced between presses and pulls.',
    category: 'glutes_lower', goal: 'Build glutes and lower-body strength', level: 'beginner',
    equipment: ['barbell', 'rack', 'bench', 'dumbbells', 'cable', 'machines', 'step'],
    days: [
      day('Glutes & Hams A', 'Hip extension and hamstrings', 0, 55, [
        lift('Barbell Hip Thrust', 4, [8, 12], 3, 120, 'Pause at full hip extension.'),
        lift('Romanian Deadlift', 3, [8, 12], 3, 90, 'Let the hips travel back.'),
        lift('Dumbbell Step-Up', 3, [8, 12], 3, 75, 'Reps per side. Minimize push-off from the floor.'),
        lift('Lying Leg Curl', 3, [10, 15], 2, 75, 'Finish by slowly straightening the knees.'),
      ]),
      day('Upper Push/Pull', 'Chest, back and shoulders', 1, 45, [
        lift('Dumbbell Bench Press', 3, [8, 12], 3, 90, 'Keep your shoulder blades settled.'),
        lift('Seated Cable Row', 3, [10, 12], 3, 75, 'Avoid leaning back to finish the pull.'),
        lift('Lat Pulldown', 3, [10, 12], 3, 75, 'Pull through your elbows.'),
        lift('Dumbbell Lateral Raise', 2, [12, 16], 3, 60, 'Lift only as high as you can control.'),
      ]),
      day('Quads & Glutes B', 'Squats and single-leg work', 3, 55, [
        lift('Goblet Squat', 4, [8, 12], 3, 90, 'Use a controlled, comfortable depth.'),
        lift('Bulgarian Split Squat', 3, [8, 10], 3, 90, 'Reps per side. Start with bodyweight if needed.'),
        lift('Barbell Hip Thrust', 3, [10, 15], 2, 90, 'Use a lighter load than on Glutes & Hams A.'),
        lift('Leg Extension', 3, [12, 15], 2, 60, 'Control both directions.'),
        lift('Standing Calf Raise', 3, [10, 15], 2, 60, 'Pause in the stretch.'),
      ]),
      day('Upper & Core', 'Upper-body balance and trunk stability', 5, 45, [
        lift('Incline Dumbbell Press', 3, [8, 12], 3, 75, 'Set the bench at a low incline.'),
        lift('One-Arm Dumbbell Row', 3, [10, 12], 3, 75, 'Reps per side. Keep hips square.'),
        lift('Face Pull', 2, [12, 16], 3, 60, 'Use a light load.'),
        timed('Plank', 3, 25, 45, 'Hold steady while breathing.'),
      ]),
    ],
  }),
  preset({
    id: 'home_dumbbell_3', name: 'Home Dumbbell & Bodyweight',
    tagline: 'Three sessions with dumbbells, a stable chair and floor space.',
    description: 'Use one or two dumbbells and leave a rest day between sessions. When the weights are fixed, progress through the rep range before adding a pause or slowing the lowering phase.',
    category: 'home_dumbbell', goal: 'Build strength and muscle at home', level: 'beginner',
    equipment: ['dumbbells', 'stable chair', 'bodyweight'],
    days: [
      day('Push & Quads', 'Pressing and knee-dominant work', 0, 40, [
        lift('Goblet Squat', 3, [8, 12], 3, 75, 'Hold a single dumbbell close to your chest.'),
        lift('Push-Up', 3, [6, 12], 3, 75, 'Use a counter height that lets you keep a straight body line.'),
        lift('Seated Dumbbell Shoulder Press', 3, [8, 12], 3, 75, 'Sit on a stable chair with feet flat.'),
        lift('Dumbbell Walking Lunge', 2, [8, 10], 3, 75, 'Reps per side. Turn and return when you run out of space.'),
      ]),
      day('Pull & Hinge', 'Back, hamstrings and grip', 2, 40, [
        lift('Romanian Deadlift', 3, [8, 12], 3, 90, 'Use dumbbells and lower them just past your knees.'),
        lift('One-Arm Dumbbell Row', 3, [8, 12], 3, 75, 'Reps per side. Brace the free hand on a stable chair.'),
        lift('Rear Delt Fly', 2, [12, 16], 3, 60, 'Use light dumbbells and hinge at the hips.'),
        lift('Dumbbell Hammer Curl', 2, [10, 15], 3, 60, 'Keep wrists neutral.'),
      ]),
      day('Full Body Athletic', 'Legs, pressing, grip and trunk', 4, 40, [
        lift('Goblet Squat', 3, [10, 15], 3, 75, 'Pause briefly at the bottom.'),
        lift('Push-Up', 3, [6, 12], 3, 75, 'Use the same height and setup as the first session.'),
        lift('One-Arm Dumbbell Row', 3, [10, 14], 3, 75, 'Reps per side. Pause at the top.'),
        timed("Farmer's Carry", 3, 30, 60, 'Take short laps or march in place with weights at your sides.'),
        timed('Plank', 2, 25, 45, 'Take slow breaths and keep hips steady.'),
      ]),
    ],
  }),
  preset({
    id: 'bootcamp_conditioning_4', name: 'Athletic Bootcamp & Conditioning',
    tagline: 'Combine strength work with short circuits, supersets and carries.',
    description: 'Start each session with controlled strength or power work. Perform exercises in a named group in order, following the rest listed after each movement. Keep conditioning efforts repeatable across rounds.',
    category: 'bootcamp', goal: 'Improve work capacity and maintain strength', level: 'intermediate',
    equipment: ['barbell', 'rack', 'bench', 'dumbbells', 'kettlebell', 'rower', 'step'],
    days: [
      day('Lower Strength + Metabolic Circuit', 'Squat then three conditioning rounds', 0, 50, [
        lift('Barbell Back Squat', 4, [5, 8], 2, 150, 'Complete your squat sets before the circuit.'),
        lift('Goblet Squat', 3, [10, 12], 3, 15, 'Keep a steady pace.', 'circuit'),
        lift('Kettlebell Swing', 3, [10, 15], 3, 15, 'Snap the hips and keep arms relaxed.', 'circuit'),
        timed('Rowing Machine', 3, 45, 90, 'Row at a brisk, repeatable effort, then rest.', 'circuit'),
      ]),
      day('Upper Push/Pull Supersets', 'Alternate pushes and pulls', 1, 45, [
        lift('Dumbbell Bench Press', 4, [8, 12], 2, 30, 'Move to the row after this set.', 'pair-a'),
        lift('One-Arm Dumbbell Row', 4, [8, 12], 2, 90, 'Reps per side. Rest after both sides.', 'pair-a'),
        lift('Push-Up', 3, [8, 15], 3, 30, 'Maintain a straight body line.', 'pair-b'),
        lift('Rear Delt Fly', 3, [12, 16], 3, 75, 'Take the full rest before repeating the pair.', 'pair-b'),
      ]),
      day('Full Body Power & Core', 'Fast hinges and controlled accessory work', 3, 45, [
        lift('Kettlebell Swing', 5, [8, 10], 3, 75, 'Stop the set if swing height or snap drops.'),
        lift('Dumbbell Step-Up', 3, [8, 10], 2, 75, 'Reps per side. Lower without dropping.'),
        lift('Standing Overhead Press', 3, [6, 10], 2, 90, 'Set your feet before each set.'),
        timed('Plank', 3, 35, 60, 'Stay still and breathe through the hold.'),
      ]),
      day('Conditioning & Carry Finisher', 'Intervals, single-leg strength and grip', 5, 40, [
        timed('Rowing Machine', 5, 60, 60, 'Use an interval pace you can repeat five times.'),
        lift('Dumbbell Walking Lunge', 3, [8, 12], 3, 75, 'Reps per side. Keep your steps controlled.'),
        timed("Farmer's Carry", 4, 40, 75, 'Walk tall and choose a load you can carry without leaning.'),
        { ...timed('Hip Mobility Flow', 2, 60, 30, 'Use slow, comfortable ranges as you cool down.'), optional: true },
      ]),
    ],
  }),
];

export const InstallProgramPresetInput = z.strictObject({
  preset_id: ProgramPresetId,
  name: TemplateInput.shape.name.optional(),
  activate: z.boolean().optional(),
});

export function listProgramPresets(): readonly ProgramPreset[] {
  return PROGRAM_PRESETS;
}

export function getProgramPreset(id: string): ProgramPreset | undefined {
  return PROGRAM_PRESETS.find((program) => program.id === id);
}

export async function installProgramPreset(tx: UserTx, ctx: ActorContext, now: Date, presetId: string, opts?: { name?: string; activate?: boolean }) {
  const program = getProgramPreset(presetId);
  if (!program) throw Errors.notFound('Program preset');
  return createTemplate(tx, ctx, now, TemplateInput.parse({
    name: opts?.name ?? program.name,
    description: program.description,
    schedule_mode: program.schedule_mode,
    cycle_span_days: program.cycle_span_days,
    drift_policy: program.drift_policy,
    activate: opts?.activate,
    days: program.days,
  }));
}
