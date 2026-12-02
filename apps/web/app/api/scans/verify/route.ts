import { respondWithEnvelope } from "@/lib/api/route-response"
import { verifyLatestScan } from "@/lib/api/scans/scans"

export async function POST(request: Request): Promise<Response> {
  return respondWithEnvelope(request, () => verifyLatestScan(request.signal))
}
