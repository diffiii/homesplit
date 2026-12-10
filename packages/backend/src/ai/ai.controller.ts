import { type AiStatus, endpoints } from "@homesplit/contracts";
import { Controller, Inject } from "@nestjs/common";
import {
  CurrentHousehold,
  HouseholdRoute,
} from "@/features/households/access/household.decorators";
import type { HouseholdContext } from "@/features/households/access/household.guard";
import { AiService } from "./ai.service";

@Controller()
export class AiController {
  private readonly ai: AiService;

  constructor(@Inject(AiService) ai: AiService) {
    this.ai = ai;
  }

  @HouseholdRoute(endpoints.getAiStatus)
  getAiStatus(
    @CurrentHousehold() household: HouseholdContext
  ): Promise<AiStatus> {
    return this.ai.status(household.householdId);
  }
}
