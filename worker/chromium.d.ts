// @sparticuz/chromium is installed only inside the sandbox VM (worker/package.json).
declare module '@sparticuz/chromium' {
  const chromium: { executablePath(): Promise<string> }
  export default chromium
}
