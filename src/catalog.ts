import catalog from '../content/scenarios.json' with { type: 'json' };

export const scenarios = catalog;
export type ScenarioId = keyof typeof scenarios;
export const languages = {
  en: { name: 'English', native: 'English' },
  es: { name: 'Spanish', native: 'Español' },
  fr: { name: 'French', native: 'Français' },
};
export type Locale = keyof typeof languages;
export const locales = Object.keys(languages) as Locale[];
export const scenarioIds = Object.keys(scenarios) as ScenarioId[];

export type Selection = { locale: Locale; scenario: ScenarioId };
const dialogueCues = ['opening', 'learner', 'followup', 'confirmation', 'closing'] as const;
export type DemoCue = typeof dialogueCues[number] | 'alternative';
export type Turn = {
  id: string;
  role: 'partner' | 'learner';
  text: string;
  final: boolean;
  cue?: DemoCue;
  english?: string;
};
export type Review = {
  status: 'ready' | 'insufficient' | 'unavailable';
  accomplishment?: string;
  quote?: string;
  alternative?: string;
  explanation?: string;
};

export function buildDemo({ locale, scenario }: Selection) {
  const translations = scenarios[scenario].translations;
  const scene = translations[locale];
  const turns = dialogueCues.map((cue, index) => ({
    id: `demo-${cue}`,
    cue,
    role: index % 2 === 0 ? 'partner' : 'learner',
    text: scene[cue],
    final: true,
    english: translations.en[cue],
  } satisfies Turn));
  const review: Review = {
    status: 'ready',
    accomplishment: scenario === 'cafe'
      ? 'You explained the mix-up and confirmed the replacement.'
      : 'You asked for an alternative and confirmed when and where it leaves.',
    quote: scenario === 'cafe' ? scene.learner : scene.confirmation,
    alternative: scene.alternative,
    explanation: scenario === 'cafe'
      ? 'A short lead-in makes the correction feel friendly and gets straight to the request.'
      : 'Repeating the departure time and platform together gives the agent a chance to catch any mix-up.',
  };
  return { turns, review };
}
