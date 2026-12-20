import {expect,test,vi} from "vitest";
import {activation,globalWriteGrant,writeLayer} from "../src/forge/activation";

const build=vi.hoisted(()=>({writeEnvironment:"PRODUCTION"}));
vi.mock("../src/forge/write-build",()=>build);

test("judging writes require a scoped grant, a matching build and an active window",()=>{
  const cfg={installationId:"site",projectId:"33",key:"REL",submittedAt:100,expires:300};
  const set=(writes?:number)=>vi.stubEnv("DOCKET_JUDGING",JSON.stringify({...cfg,writes}));
  const read=(project?:string,now=150,site="site")=>activation(site,project,"PRODUCTION",now);
  try {
    set();
    expect(read("33")?.writes).toBe(0);
    set(3);
    expect(read("33")?.writes).toBe(3);
    expect(read()).toBeNull();
    expect(globalWriteGrant("site","PRODUCTION",150)?.projectId).toBe("33");
    for(const action of ["post_comment","create_issue","convert_private_task","change_assignee","change_priority","change_due","transition"] as const)
      expect(writeLayer(read("33")).modes[action]).toBe("require_approval");
    for(const grant of [read("34"),read("33",99),globalWriteGrant("site","PRODUCTION",300),globalWriteGrant("other","PRODUCTION",150)])
      expect(grant).toBeNull();
    for(const writes of [-1,21,1.5]){set(writes);expect(read("33")).toBeNull();}
    set(3);
    vi.stubEnv("DOCKET_READ_ONLY_REVIEW","true");
    expect(read("33")?.writes).toBe(0);
    expect(globalWriteGrant("site","PRODUCTION",150)).toBeNull();
    vi.stubEnv("DOCKET_READ_ONLY_REVIEW","false");
    for(const mode of ["DEVELOPMENT","disabled"]){
      build.writeEnvironment=mode;
      expect(read("33")?.writes).toBe(0);
      expect(globalWriteGrant("site","PRODUCTION",150)).toBeNull();
    }
  } finally {vi.unstubAllEnvs();}
});

test.each(["DVD","DVQ"])("removing %s activation closes project and global writes",key=>{
  const config=JSON.stringify([{installationId:"site",projectId:"33",key,writes:1,guardian:true}]);
  try {
    build.writeEnvironment="DEVELOPMENT";
    vi.stubEnv("DOCKET_ACTIVATION",config);
    expect(globalWriteGrant("site","DEVELOPMENT")?.writes).toBeGreaterThan(0);
    build.writeEnvironment="disabled";
    expect(globalWriteGrant("site","DEVELOPMENT")).toBeNull();
    build.writeEnvironment="DEVELOPMENT";
    vi.stubEnv("DOCKET_ACTIVATION",undefined);
    expect(globalWriteGrant("site","DEVELOPMENT")).toBeNull();
    expect(activation("site","33","DEVELOPMENT")).toBeNull();
  } finally {build.writeEnvironment="PRODUCTION";vi.unstubAllEnvs();}
});
