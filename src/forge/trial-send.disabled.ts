export async function transmit(_body:object):Promise<never> { throw Error("DISABLED"); }
export const sendResponses=transmit;
