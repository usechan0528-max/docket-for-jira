import { z } from "zod";
import { BASE_SKILLS_BY_NAME, MAX_SKILLS_PER_AGENT } from "../domain/library/catalog";

export const agentSkills = z.array(z.string().refine(name => BASE_SKILLS_BY_NAME.has(name)))
  .max(MAX_SKILLS_PER_AGENT).refine(names => new Set(names).size === names.length);
