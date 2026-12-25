import { computeMultimodalJourneys } from '../algorithms/journeyPlanner.js';
import type { JourneyPlanRequest } from '../types/index.js';

export async function planJourney(request: JourneyPlanRequest) {
  return computeMultimodalJourneys(request);
}
