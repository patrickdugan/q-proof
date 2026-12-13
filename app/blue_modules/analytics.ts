// QProof demonstration fork: never send diagnostic data to the upstream project.
const analytics = async (_event: string) => {};
analytics.setOptOut = (_value: boolean) => {};
analytics.logError = (_message: string) => {};
export default analytics;
