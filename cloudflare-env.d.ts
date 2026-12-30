declare namespace Cloudflare {
  interface Env {
    DB?: D1Database;
    BUCKET?: R2Bucket;
    DEEPSEEK_API_KEY?: string;
    ADMIN_PASSWORD?: string;
    SESSION_SIGNING_KEY?: string;
  }
}
