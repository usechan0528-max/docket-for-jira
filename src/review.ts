import {approvedReview} from "./forge/review-grant";
import {getAppContext} from "@forge/api";
import type {AsyncEvent} from "@forge/events";
import {revisions} from "./forge/database";
import {consumeReview, publishReview, REVIEW_QUEUE} from "./forge/review-runtime";

export async function consume(event:AsyncEvent) {
  if(event.queueName!==REVIEW_QUEUE) return;
  await consumeReview(revisions,getAppContext().installationAri.installationId,event.body,
    task=>approvedReview(revisions,task),publishReview);
}
