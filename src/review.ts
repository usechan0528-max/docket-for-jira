import {getAppContext} from "@forge/api";
import type {AsyncEvent} from "@forge/events";
import {revisions} from "./forge/database";
import {consumeReview, REVIEW_QUEUE} from "./forge/review-runtime";

export async function consume(event:AsyncEvent) {
  if(event.queueName!==REVIEW_QUEUE) return;
  // The first integration has no approved offline model or quote. Park for manual review.
  await consumeReview(revisions,getAppContext().installationAri.installationId,event.body);
}
