import { ApiError } from "@/lib/api/response"
import { readJsonBody, respondWithEnvelope } from "@/lib/api/route-response"
import { refreshScannedProject } from "@/lib/api/scans/scans"

export async function POST(request: Request): Promise<Response> {
  return respondWithEnvelope(request, async () => {
    const body = await readJsonBody<{ path?: unknown }>(request)
    if (
      typeof body !== "object"
      || body === null
      || Array.isArray(body)
      || typeof body.path !== "string"
      || !body.path.trim()
    ) {
      throw new ApiError(400, "A project path is required.", "VALIDATION_ERROR")
    }
    return refreshScannedProject(body.path, request.signal)
  })
}
