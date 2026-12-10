import {
  AiStatus,
  HouseholdFeatures,
  HouseholdIdParams,
  UpdateHouseholdFeaturesRequest,
} from "../features/households";
import type { Endpoint } from "./endpoint";
import { HOUSEHOLD } from "./paths";

export const householdEndpoints = {
  deleteHousehold: {
    method: "DELETE",
    path: HOUSEHOLD,
    params: HouseholdIdParams,
    status: 204,
    response: null,
  },
  /** Reads the configuration and the usage; never calls the provider or counts as a request. */
  getAiStatus: {
    method: "GET",
    path: `${HOUSEHOLD}/ai`,
    params: HouseholdIdParams,
    status: 200,
    response: AiStatus,
  },
  getHouseholdFeatures: {
    method: "GET",
    path: `${HOUSEHOLD}/features`,
    params: HouseholdIdParams,
    status: 200,
    response: HouseholdFeatures,
  },
  updateHouseholdFeatures: {
    method: "PATCH",
    path: `${HOUSEHOLD}/features`,
    params: HouseholdIdParams,
    body: UpdateHouseholdFeaturesRequest,
    status: 200,
    response: HouseholdFeatures,
  },
} as const satisfies Record<string, Endpoint>;
