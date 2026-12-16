import { getFetchLogStore } from "@/lib/fetch-log";
import { handleGet } from "@/lib/handle-fetch-logs";

export async function GET(request: Request) {
  return handleGet(request, getFetchLogStore(), process.env.ADMIN_TOKEN);
}
