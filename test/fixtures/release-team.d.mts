import type {CallerContext,ReleaseTeamStore,ReleaseTeamDeps,ReleaseReviewJob} from "../../src/domain/release-team/index.js";
export const mina: CallerContext;
export const jin: CallerContext;
export function world(options:{store:ReleaseTeamStore}):ReleaseTeamDeps & {runs:{jobs:ReleaseReviewJob[]}};
