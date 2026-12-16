/**
 * นโยบาย "ไม่ออกนอกคณะ" ระดับโค้ด — เรียกก่อนใช้ LLM ที่ออกอินเทอร์เน็ต
 * LLM ที่รันในคณะ (vLLM) และ mock ผ่านได้เสมอ ที่เหลือต้องมีความยินยอมรายชิ้น
 */
export function assertMayLeaveFaculty(externalUseConsent: boolean | undefined, llmName: string): void {
  const stays = llmName.startsWith('vllm') || llmName.startsWith('mock');
  if (!stays && externalUseConsent !== true) {
    throw new Error(
      `ปฏิเสธการส่งออก: ${llmName} ออกนอกคณะ แต่ชิ้นงานนี้ไม่มีความยินยอมรายชิ้น (ดูเอกสาร 01 §4.4.6)`,
    );
  }
}
