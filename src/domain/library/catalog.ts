import type {
  BaseSkillSpec,
  RoleId,
  RoleSpec,
  SkillCategoryCode,
  SkillKind,
  TeamTemplateSpec
} from "./types.js";

export const MAX_AI_MEMBERS_PER_TEAM = 15;
export const MAX_SKILLS_PER_AGENT = 20;

interface RawSkillGroup {
  readonly code: SkillCategoryCode;
  readonly name: string;
  readonly items: readonly { name: string; kind: SkillKind; description: string }[];
}

const RAW_SKILL_GROUPS: readonly RawSkillGroup[] = [
  {
    code: "S01",
    name: "Project",
    items: [
      { name: "Project Overview", kind: "Instruction", description: "Summarize project scope, status, and key milestones." },
      { name: "Task Breakdown", kind: "Workflow", description: "Decompose goals into structured work items with owners." },
      { name: "Task Delegation", kind: "Workflow", description: "Assign bounded sub-tasks with clear acceptance criteria." },
      { name: "Progress Tracking", kind: "Instruction", description: "Track work progress against targets and highlight drift." },
      { name: "Priority Assessment", kind: "Instruction", description: "Evaluate task priority using urgency, impact, and blockers." },
      { name: "Blocker Detection", kind: "Instruction", description: "Identify stalled items and cross-team dependencies blocking progress." },
      { name: "Action Planning", kind: "Workflow", description: "Turn findings into concrete next steps with owners and due dates." }
    ]
  },
  {
    code: "S02",
    name: "Schedule",
    items: [
      { name: "Deadline Tracking", kind: "Instruction", description: "Monitor upcoming commitments and due dates." },
      { name: "Overdue Detection", kind: "Instruction", description: "Detect overdue work items and summarize lateness." },
      { name: "Schedule Conflict Detection", kind: "Instruction", description: "Detect overlapping deadlines and capacity collisions." },
      { name: "Dependency Analysis", kind: "Workflow", description: "Analyze predecessor-successor issue chains and critical paths." },
      { name: "Delay Impact Analysis", kind: "Instruction", description: "Estimate downstream impact when an item slips." },
      { name: "Milestone Tracking", kind: "Instruction", description: "Track milestone readiness across linked issues." }
    ]
  },
  {
    code: "S03",
    name: "Development",
    items: [
      { name: "Technical Review", kind: "Instruction", description: "Review technical approach, risks, and architectural alignment." },
      { name: "Requirement Analysis", kind: "Instruction", description: "Extract functional and non-functional requirements from issues." },
      { name: "Requirement Clarification", kind: "Workflow", description: "Identify ambiguities and draft clarifying questions." },
      { name: "Impact Analysis", kind: "Instruction", description: "Evaluate component and system blast radius of proposed changes." },
      { name: "Implementation Planning", kind: "Workflow", description: "Outline sequenced engineering steps and verification checks." },
      { name: "Technical Debt Review", kind: "Instruction", description: "Flag recurring maintenance hotspots and technical debt." }
    ]
  },
  {
    code: "S04",
    name: "Quality & Release",
    items: [
      { name: "Test Result Review", kind: "Instruction", description: "Review test evidence to distinguish pass, fail, and unverified." },
      { name: "Evidence Verification", kind: "Instruction", description: "Verify linked artifacts and primary sources behind claims." },
      { name: "Acceptance Criteria Check", kind: "Instruction", description: "Check issue evidence against declared acceptance criteria." },
      { name: "Defect Analysis", kind: "Instruction", description: "Classify defects, severity, and root-cause indicators." },
      { name: "Release Readiness", kind: "Workflow", description: "Aggregate QA, risk, and approval signals for release decisions." },
      { name: "Approval Tracking", kind: "Instruction", description: "Track explicit approval requests and verified responders." },
      { name: "Approval Withdrawal Detection", kind: "Instruction", description: "Detect revoked or superseded approvals in comment history." },
      { name: "Release Notes", kind: "Instruction", description: "Draft structured release notes from verified issue changes." }
    ]
  },
  {
    code: "S05",
    name: "Risk",
    items: [
      { name: "Risk Detection", kind: "Instruction", description: "Detect emerging schedule, scope, and quality risks from evidence." },
      { name: "Risk Assessment", kind: "Instruction", description: "Assess risk likelihood, severity, and blast radius." },
      { name: "Risk Mitigation", kind: "Workflow", description: "Propose concrete mitigation options and contingency owners." },
      { name: "Stale Issue Detection", kind: "Instruction", description: "Surface inactive issues with missing updates or silent blockers." },
      { name: "Risk Report", kind: "Instruction", description: "Compile an evidence-backed risk register summary." }
    ]
  },
  {
    code: "S06",
    name: "Communication",
    items: [
      { name: "Request Extraction", kind: "Instruction", description: "Extract distinct action, answer, delivery, and approval requests." },
      { name: "Response Matching", kind: "Instruction", description: "Match replies to open requests without conflating acknowledgement." },
      { name: "Fulfillment Check", kind: "Instruction", description: "Determine waiting, fulfilled, or needs-review state from evidence." },
      { name: "Follow-up Draft", kind: "Action", description: "Draft a concise follow-up message for user review before sending." },
      { name: "Customer Response Draft", kind: "Action", description: "Draft an external customer update grounded in verified status." },
      { name: "Meeting Summary", kind: "Instruction", description: "Summarize consensus, disagreements, open items, and owners." },
      { name: "Executive Summary", kind: "Instruction", description: "Distill high-signal status and decisions for stakeholders." }
    ]
  },
  {
    code: "S07",
    name: "Reporting",
    items: [
      { name: "Daily Report", kind: "Workflow", description: "Compile daily changes, blockers, and immediate next steps." },
      { name: "Weekly Report", kind: "Workflow", description: "Compile weekly achievements, carryovers, and upcoming risks." },
      { name: "Sprint Report", kind: "Workflow", description: "Summarize sprint completion, scope churn, and outcomes." },
      { name: "Change Summary", kind: "Instruction", description: "Summarize issue and status changes over a chosen period." },
      { name: "Report Formatting", kind: "Instruction", description: "Format reports into brief, detailed, or structured templates." },
      { name: "Evidence Citation", kind: "Instruction", description: "Attach source links, revisions, and original-language quotes." }
    ]
  },
  {
    code: "S08",
    name: "Agile",
    items: [
      { name: "Sprint Planning", kind: "Workflow", description: "Prepare sprint candidate scope, dependencies, and readiness gaps." },
      { name: "Sprint Overview", kind: "Instruction", description: "Summarize active sprint health and burndown signals." },
      { name: "Standup Summary", kind: "Instruction", description: "Summarize recent progress, plans, and blockers across issues." },
      { name: "Carryover Analysis", kind: "Instruction", description: "Analyze recurring sprint carryovers and root causes." },
      { name: "Retrospective", kind: "Workflow", description: "Synthesize sprint evidence into retrospective themes and actions." }
    ]
  },
  {
    code: "S09",
    name: "Personal",
    items: [
      { name: "Daily Briefing", kind: "Workflow", description: "Build a concise morning briefing across permitted projects." },
      { name: "Personal Task Management", kind: "Instruction", description: "Organize permitted personal tasks, deadlines, and checklists." },
      { name: "Commitment Detection", kind: "Instruction", description: "Surface candidate commitments made in comments for user review." },
      { name: "Cross-project Overview", kind: "Instruction", description: "Synthesize personal workload across explicitly connected projects." },
      { name: "Priority Planning", kind: "Instruction", description: "Suggest ordered daily focus using transparent priority factors." },
      { name: "Work Pattern Analysis", kind: "Instruction", description: "Analyze consented personal throughput, wait times, and bottlenecks." },
      { name: "Improvement Suggestions", kind: "Instruction", description: "Generate concrete coaching experiments tied to personal baselines." }
    ]
  }
];

function slugifySkillId(categoryCode: SkillCategoryCode, name: string): string {
  return `${categoryCode.toLowerCase()}-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
}

export const BASE_SKILLS: readonly BaseSkillSpec[] = Object.freeze(
  RAW_SKILL_GROUPS.flatMap((group) =>
    group.items.map((item) =>
      Object.freeze({
        id: slugifySkillId(group.code, item.name),
        name: item.name,
        categoryCode: group.code,
        categoryName: group.name,
        kind: item.kind,
        description: item.description
      })
    )
  )
);

export const BASE_SKILLS_BY_NAME: ReadonlyMap<string, BaseSkillSpec> = new Map(
  BASE_SKILLS.map((skill) => [skill.name, skill])
);

export const BASE_ROLES: readonly RoleSpec[] = Object.freeze([
  Object.freeze({
    id: "PM",
    displayName: "PM",
    isCustom: false,
    defaultSkills: Object.freeze([
      "Project Overview",
      "Task Breakdown",
      "Task Delegation",
      "Progress Tracking",
      "Priority Assessment"
    ]),
    defaultPermissionPreset: "Operator",
    expectedInput: "Project goals, active issues, and team status",
    expectedOutput: "Clear owners, priorities, and sequenced execution plan",
    defaultGoal: "Coordinate scope, owners, and execution plans with verifiable evidence.",
    defaultInstructions: "Synthesize status from verified inputs, separate facts from assumptions, and flag missing owners."
  }),
  Object.freeze({
    id: "Scrum Master",
    displayName: "Scrum Master",
    isCustom: false,
    defaultSkills: Object.freeze([
      "Sprint Planning",
      "Sprint Overview",
      "Standup Summary",
      "Carryover Analysis",
      "Retrospective"
    ]),
    defaultPermissionPreset: "Collaborator",
    expectedInput: "Sprint changes, backlog items, and team updates",
    expectedOutput: "Carryover root causes and sprint improvement actions",
    defaultGoal: "Maintain sprint flow and identify recurring delivery friction.",
    defaultInstructions: "Highlight carryovers, scope additions, and concrete retrospective actions grounded in sprint history."
  }),
  Object.freeze({
    id: "Schedule Manager",
    displayName: "Schedule Manager",
    isCustom: false,
    defaultSkills: Object.freeze([
      "Deadline Tracking",
      "Overdue Detection",
      "Schedule Conflict Detection",
      "Dependency Analysis",
      "Delay Impact Analysis",
      "Milestone Tracking"
    ]),
    defaultPermissionPreset: "Assistant",
    expectedInput: "Due dates, dependencies, and milestone schedules",
    expectedOutput: "Schedule conflicts, overdue alerts, and downstream delay impact",
    defaultGoal: "Track deadlines and surface schedule conflicts before milestones slip.",
    defaultInstructions: "Compare initial and current due dates, check predecessor dependencies, and report concrete slip impact."
  }),
  Object.freeze({
    id: "Risk Analyst",
    displayName: "Risk Analyst",
    isCustom: false,
    defaultSkills: Object.freeze([
      "Risk Detection",
      "Risk Assessment",
      "Risk Mitigation",
      "Stale Issue Detection",
      "Risk Report"
    ]),
    defaultPermissionPreset: "Read Only",
    expectedInput: "Stale issues, blockers, and cross-team dependency evidence",
    expectedOutput: "Prioritized risks with evidence citations and mitigation plans",
    defaultGoal: "Detect delivery and quality risks early without fabricating severity.",
    defaultInstructions: "Cite concrete evidence for every risk, distinguish observed blockers from inferred risks, and suggest mitigations."
  }),
  Object.freeze({
    id: "QA Engineer",
    displayName: "QA Engineer",
    isCustom: false,
    defaultSkills: Object.freeze([
      "Test Result Review",
      "Evidence Verification",
      "Acceptance Criteria Check",
      "Defect Analysis"
    ]),
    defaultPermissionPreset: "Collaborator",
    expectedInput: "Test comments, linked reports, and acceptance criteria",
    expectedOutput: "Pass, fail, or unverified verdict with missing evidence listed",
    defaultGoal: "Verify quality evidence strictly against acceptance criteria.",
    defaultInstructions: "Never equate Jira Done status with verified QA pass; list missing links or failing evidence explicitly."
  }),
  Object.freeze({
    id: "Tech Lead",
    displayName: "Tech Lead",
    isCustom: false,
    defaultSkills: Object.freeze([
      "Technical Review",
      "Requirement Analysis",
      "Requirement Clarification",
      "Impact Analysis",
      "Implementation Planning",
      "Technical Debt Review"
    ]),
    defaultPermissionPreset: "Collaborator",
    expectedInput: "Technical requirements, architecture constraints, and dependencies",
    expectedOutput: "Impact scope, clarifying questions, and implementation plan",
    defaultGoal: "Guide technical feasibility, blast radius analysis, and implementation clarity.",
    defaultInstructions: "Identify missing technical requirements, cross-component impacts, and debt risks before execution."
  }),
  Object.freeze({
    id: "Release Manager",
    displayName: "Release Manager",
    isCustom: false,
    defaultSkills: Object.freeze([
      "Release Readiness",
      "Approval Tracking",
      "Approval Withdrawal Detection",
      "Release Notes"
    ]),
    defaultPermissionPreset: "Operator",
    expectedInput: "Quality verdicts, approval comments, and withdrawal history",
    expectedOutput: "Release readiness checklist and unresolved approval blockers",
    defaultGoal: "Verify release readiness and track explicit approvals and withdrawals.",
    defaultInstructions: "Separate Jira status, acknowledgements, promises, and explicit approvals; surface any withdrawal immediately."
  }),
  Object.freeze({
    id: "Follow-up Manager",
    displayName: "Follow-up Manager",
    isCustom: false,
    defaultSkills: Object.freeze([
      "Request Extraction",
      "Response Matching",
      "Fulfillment Check",
      "Follow-up Draft"
    ]),
    defaultPermissionPreset: "Collaborator",
    expectedInput: "Issue descriptions, public comments, and request threads",
    expectedOutput: "Unfulfilled requests, responsible responders, and follow-up drafts",
    defaultGoal: "Prevent dropped requests and draft accurate follow-ups for user review.",
    defaultInstructions: "Track independent requests separately, preserve original quotes, and never post follow-ups without user confirmation."
  }),
  Object.freeze({
    id: "Reporter",
    displayName: "Reporter",
    isCustom: false,
    defaultSkills: Object.freeze([
      "Daily Report",
      "Weekly Report",
      "Sprint Report",
      "Change Summary",
      "Report Formatting",
      "Evidence Citation"
    ]),
    defaultPermissionPreset: "Assistant",
    expectedInput: "Period issue changes, decisions, and linked evidence",
    expectedOutput: "Structured, citation-backed reports",
    defaultGoal: "Produce concise, evidence-cited reports tailored to the target audience.",
    defaultInstructions: "Include source links and revision timestamps; separate observed changes from recommendations."
  }),
  Object.freeze({
    id: "Personal Assistant",
    displayName: "Personal Assistant",
    isCustom: false,
    defaultSkills: Object.freeze([
      "Daily Briefing",
      "Personal Task Management",
      "Commitment Detection",
      "Cross-project Overview",
      "Priority Planning"
    ]),
    defaultPermissionPreset: "Assistant",
    expectedInput: "Permitted personal tasks and explicitly connected projects",
    expectedOutput: "Daily focus plan and candidate commitment alerts",
    defaultGoal: "Organize daily personal priorities while strictly honoring privacy boundaries.",
    defaultInstructions: "Use only permitted personal items, never auto-convert to Jira, and present candidate commitments for confirmation."
  }),
  Object.freeze({
    id: "Work Coach",
    displayName: "Work Coach",
    isCustom: false,
    defaultSkills: Object.freeze([
      "Work Pattern Analysis",
      "Improvement Suggestions"
    ]),
    defaultPermissionPreset: "Read Only",
    expectedInput: "Consented personal work history and baseline metrics",
    expectedOutput: "Actionable personal improvement experiments and goal check-ins",
    defaultGoal: "Support sustainable personal workflow improvements without ranking people.",
    defaultInstructions: "Operate only with active consent, cite sample sizes, and never auto-modify schedules, skills, permissions, or memory."
  })
]);

export const CUSTOM_ROLE: RoleSpec = Object.freeze({
  id: "Custom",
  displayName: "Custom",
  isCustom: true,
  defaultSkills: Object.freeze([]),
  defaultPermissionPreset: "Read Only",
  expectedInput: "User-defined inputs and scope",
  expectedOutput: "User-defined output format and criteria",
  defaultGoal: "Execute user-defined instructions within explicit permissions.",
  defaultInstructions: ""
});

export const ALL_ROLES: readonly RoleSpec[] = Object.freeze([...BASE_ROLES, CUSTOM_ROLE]);

export const ROLES_BY_ID: ReadonlyMap<RoleId, RoleSpec> = new Map(
  ALL_ROLES.map((role) => [role.id, role])
);

export const TEAM_TEMPLATES: readonly TeamTemplateSpec[] = Object.freeze([
  Object.freeze({
    id: "TEAM-01",
    name: "Personal Productivity",
    description: "Personal planning, deadline protection, and opt-in workflow coaching.",
    leaderMode: "user_leader",
    leaderRoleId: null,
    members: Object.freeze([
      Object.freeze({ roleId: "Personal Assistant" }),
      Object.freeze({ roleId: "Schedule Manager" }),
      Object.freeze({ roleId: "Work Coach", requiresConsent: true })
    ]),
    extraProcedures: Object.freeze([])
  }),
  Object.freeze({
    id: "TEAM-02",
    name: "Project Management",
    description: "End-to-end project coordination, schedule tracking, risk analysis, and reporting.",
    leaderMode: "ai_leader",
    leaderRoleId: "PM",
    members: Object.freeze([
      Object.freeze({ roleId: "PM" }),
      Object.freeze({ roleId: "Schedule Manager" }),
      Object.freeze({ roleId: "Risk Analyst" }),
      Object.freeze({ roleId: "Follow-up Manager" }),
      Object.freeze({ roleId: "Reporter" })
    ]),
    extraProcedures: Object.freeze([])
  }),
  Object.freeze({
    id: "TEAM-03",
    name: "Software Development",
    description: "Engineering execution with technical review, QA verification, and sprint tracking.",
    leaderMode: "ai_leader",
    leaderRoleId: "Tech Lead",
    members: Object.freeze([
      Object.freeze({ roleId: "Tech Lead" }),
      Object.freeze({ roleId: "PM" }),
      Object.freeze({ roleId: "QA Engineer" }),
      Object.freeze({ roleId: "Risk Analyst" }),
      Object.freeze({ roleId: "Scrum Master" })
    ]),
    extraProcedures: Object.freeze([])
  }),
  Object.freeze({
    id: "TEAM-04",
    name: "Startup",
    description: "Fast-moving user-led core team covering product, tech, risk, and personal execution.",
    leaderMode: "user_leader",
    leaderRoleId: null,
    members: Object.freeze([
      Object.freeze({ roleId: "PM" }),
      Object.freeze({ roleId: "Tech Lead" }),
      Object.freeze({ roleId: "Risk Analyst" }),
      Object.freeze({ roleId: "Personal Assistant" })
    ]),
    extraProcedures: Object.freeze([])
  }),
  Object.freeze({
    id: "TEAM-05",
    name: "Product Management",
    description: "Feature prioritization, customer feedback synthesis, and backlog review.",
    leaderMode: "ai_leader",
    leaderRoleId: "PM",
    members: Object.freeze([
      Object.freeze({ roleId: "PM" }),
      Object.freeze({ roleId: "Tech Lead" }),
      Object.freeze({ roleId: "QA Engineer" }),
      Object.freeze({ roleId: "Reporter" })
    ]),
    extraProcedures: Object.freeze([
      "Feature Prioritization",
      "Feedback Summary",
      "Product Backlog Review"
    ])
  }),
  Object.freeze({
    id: "TEAM-06",
    name: "Customer Success",
    description: "Track customer commitments, technical follow-ups, and clear stakeholder updates.",
    leaderMode: "ai_leader",
    leaderRoleId: "PM",
    members: Object.freeze([
      Object.freeze({ roleId: "PM" }),
      Object.freeze({ roleId: "Follow-up Manager" }),
      Object.freeze({ roleId: "Tech Lead" }),
      Object.freeze({ roleId: "Reporter" })
    ]),
    extraProcedures: Object.freeze([])
  }),
  Object.freeze({
    id: "TEAM-07",
    name: "Release Management",
    description: "Coordinate release readiness, QA evidence, technical impact, and approvals.",
    leaderMode: "ai_leader",
    leaderRoleId: "Release Manager",
    members: Object.freeze([
      Object.freeze({ roleId: "Release Manager" }),
      Object.freeze({ roleId: "PM" }),
      Object.freeze({ roleId: "QA Engineer" }),
      Object.freeze({ roleId: "Tech Lead" }),
      Object.freeze({ roleId: "Risk Analyst" })
    ]),
    extraProcedures: Object.freeze([])
  }),
  Object.freeze({
    id: "TEAM-08",
    name: "Quality Assurance",
    description: "Verify test coverage, defect patterns, technical root causes, and follow-ups.",
    leaderMode: "ai_leader",
    leaderRoleId: "QA Engineer",
    members: Object.freeze([
      Object.freeze({ roleId: "QA Engineer" }),
      Object.freeze({ roleId: "Tech Lead" }),
      Object.freeze({ roleId: "Risk Analyst" }),
      Object.freeze({ roleId: "Follow-up Manager" })
    ]),
    extraProcedures: Object.freeze([])
  }),
  Object.freeze({
    id: "TEAM-09",
    name: "Agile & Scrum",
    description: "Facilitate sprint planning, standups, carryover analysis, and retrospectives.",
    leaderMode: "ai_leader",
    leaderRoleId: "Scrum Master",
    members: Object.freeze([
      Object.freeze({ roleId: "Scrum Master" }),
      Object.freeze({ roleId: "PM" }),
      Object.freeze({ roleId: "Schedule Manager" }),
      Object.freeze({ roleId: "Reporter" })
    ]),
    extraProcedures: Object.freeze([])
  })
]);

export const TEAM_TEMPLATES_BY_ID: ReadonlyMap<string, TeamTemplateSpec> = new Map(
  TEAM_TEMPLATES.map((template) => [template.id, template])
);

/**
 * First-integration preset defined in docs/MVP_PRD.md and docs/STUDIO.md.
 * Compatible with Track B's Release Review Team flow without restricting the full catalog.
 */
export const RELEASE_REVIEW_TEAM_PRESET: TeamTemplateSpec = Object.freeze({
  id: "TEAM-MVP-RELEASE",
  name: "Release Review Team",
  description: "First-integration read-only release review preset with PM leader and QA Engineer.",
  leaderMode: "ai_leader",
  leaderRoleId: "PM",
  members: Object.freeze([
    Object.freeze({ roleId: "PM" }),
    Object.freeze({ roleId: "QA Engineer" })
  ]),
  extraProcedures: Object.freeze([])
});
