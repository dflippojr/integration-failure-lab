// The scenario fields the browser gets, and the checks that every scenario can ship.
// Guided mode renders the lesson after every run, so a scenario without one has nothing to show there.
// The shipped engine does not validate (#196), so a scenario the Java runner would refuse fails the build here instead,
// with the rule's reason from engine/rules.js.
// In its own module, so the tests import it and the checks count toward coverage.
import { fileRefusal, refusal, shown } from '../engine/rules.js';

const check = (scenario, rules) => {
  const refused = rules(scenario);
  if (refused) throw new Error(`Scenario ${shown(scenario.id)}: ${refused.reason}`);
};

// The scenarios with an overloaded service (#232) ship in storm.js, with the network that plays them, and load when a
// visitor opens one: the page's first load has a byte budget (test/dist.test.js). scenarios.js lists their id and title.
const isStorm = scenario => scenario.failures?.overload != null;
// The browser reads only these fields: expect is the test oracle and order is only the sort key.
const shipped = ({ id, title, summary, failures, safeguards, lesson }) => ({ id, title, summary, failures, safeguards, lesson });

// The colours ui/lab.js gives the trace entries that only an overloaded service has.
export const STORM_TONES = { outage: 'bad', overloaded: 'bad', refused: 'warn', recovered: 'good' };

// tags: the failure as the page labels it. ui/lab.js words the other failures itself; here that would cost every visitor bytes.
export const stormScenarios = scenarios => Object.fromEntries(scenarios.filter(isStorm).map(s => {
  const { clients, capacity } = s.failures.overload;
  return [s.id, { ...shipped(s), tags: ['service down for half a second', `${clients} clients call at once`, `room for ${capacity} requests at a time`] }];
}));

export function browserScenarios(scenarios) {
  scenarios.forEach(scenario => check(scenario, fileRefusal));
  const withoutLesson = scenarios.filter(({ lesson }) => typeof lesson !== 'string' || lesson.trim() === '').map(({ id }) => id);
  if (withoutLesson.length) {
    throw new Error(`Scenarios without a non-empty lesson: ${withoutLesson.join(', ')}. Guided mode needs one for every scenario.`);
  }
  scenarios.forEach(scenario => check(scenario, refusal));
  return scenarios.map(s => (isStorm(s) ? { id: s.id, title: s.title } : shipped(s)));
}
