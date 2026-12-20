import {approvedReview} from "./forge/review-grant";
import {getAppContext} from "@forge/api";
import type {AsyncEvent} from "@forge/events";
import {revisions} from "./forge/database";
import {consumeReview, publishReview, REVIEW_QUEUE} from "./forge/review-runtime";
import {activeTestControls,withReviewFault} from "./forge/test-controls";

export async function consume(event:AsyncEvent) {
  if(event.queueName!==REVIEW_QUEUE) return;
  const context=getAppContext();
  const controls=activeTestControls(()=>context.environmentType,context.installationAri.installationId);
  await consumeReview(revisions,context.installationAri.installationId,event.body,
    async task=>withReviewFault(await approvedReview(revisions,task),task,controls),publishReview);
}
