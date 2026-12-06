// Arabic for ui/Results.tsx (who got a campaign's or an automation's message, and what happened), with the reasons from core/rules.
import type { Dict } from "../index";

export const results: Dict = {
  // Tiles
  "Would be sent": "ستُرسل",
  "Would be skipped": "ستُتخطّى",
  "Still checking": "قيد التحقق",
  "Recipients": "المستلمون",
  "Sent": "أُرسلت",
  "Delivered": "تم التسليم",
  "Read": "مقروءة",
  "Replies": "الردود",
  "Failed": "فشل الإرسال",
  "Skipped": "تم تخطّيها",
  "Stops": "طلبات الإيقاف",

  // Filters and states
  "Filter the recipients": "تصفية المستلمين",
  "All": "الكل",
  "Waiting": "في الانتظار",
  "Sending": "جارٍ الإرسال",
  "Would send": "ستُرسل",
  "Cancelled": "ملغاة",
  "Nobody here": "لا أحد هنا",
  "No recipient yet.": "لا يوجد مستلم بعد.",
  "No recipient in this state.": "لا يوجد مستلم في هذه الحالة.",
  "Open this chat": "فتح هذه المحادثة",
  "Replied {when}": "ردّ {when}",
  "Replied": "ردّ",
  "Stopped": "متوقفة",
  "Show 50 more": "عرض 50 إضافية",

  // Why someone was left out or a send failed (core REASON_LABEL)
  "No WhatsApp number": "لا يوجد رقم واتساب",
  "Number already on an older account": "الرقم مسجَّل في حساب أقدم",
  "Team or test account": "حساب للفريق أو للاختبار",
  "Suspended account": "حساب موقوف",
  "Asked to stop messages": "طلب إيقاف الرسائل",
  "US number: WhatsApp doesn't deliver marketing there": "رقم أمريكي: واتساب لا يسلّم الرسائل التسويقية هناك",
  "Already got this template": "استلم هذا القالب من قبل",
  "Contacted recently (frequency cap)": "تمت مراسلته مؤخرًا (حد التكرار)",
  "Changed or removed their number": "غيّر رقمه أو أزاله",
  "No longer applies to them": "لم يعد ينطبق عليه",
  "A blank had no value": "أحد الفراغات بلا قيمة",
  "Too late to be useful": "فات وقت الاستفادة منها",
  "Interrupted: not retried, to never send twice": "انقطع الإرسال: لم تُعَد المحاولة حتى لا تُرسل مرتين أبدًا",
  "The template couldn't be sent": "تعذّر إرسال القالب",
  "WhatsApp couldn't deliver it": "تعذّر على واتساب تسليمها",
  "WhatsApp's own limit for this person": "حد واتساب نفسه لهذا الشخص",
  "A problem on the WhatsApp account": "مشكلة في حساب واتساب",
  "Refused by WhatsApp": "رفضها واتساب",
};
