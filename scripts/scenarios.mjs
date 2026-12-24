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

// The page does not play an overloaded service yet: neither the shipped engine nor ui/lab.js knows failures.overload.
// Until the page part of #232 adds both, these scenarios and their recordings stay out of the bundle.
export const onPage = scenario => scenario.failures?.overload == null;

export function browserScenarios(scenarios) {
  scenarios.forEach(scenario => check(scenario, fileRefusal));
  const withoutLesson = scenarios.filter(({ lesson }) => typeof lesson !== 'string' || lesson.trim() === '').map(({ id }) => id);
  if (withoutLesson.length) {
    throw new Error(`Scenarios without a non-empty lesson: ${withoutLesson.join(', ')}. Guided mode needs one for every scenario.`);
  }
  scenarios.forEach(scenario => check(scenario, refusal));
  // The browser reads only these fields: expect is the test oracle and order is only the sort key.
  return scenarios.filter(onPage).map(({ id, title, summary, failures, safeguards, lesson }) => ({ id, title, summary, failures, safeguards, lesson }));
}
