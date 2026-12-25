// Published wording is immutable. Legal-pack approval remains tracked internally in REQ-032.
export const DRIVER_AGREEMENT_VERSION = "2";
export const DRIVER_AGREEMENTS: Record<string, { title: string; text: string }[]> = {
  "2": [
    {
      title: "Working with Terrax Media",
      text: "You work as an independent contractor. You choose whether to accept a job. Your job offer sets out the car, dates, advert and payment terms for that job.",
    },
    {
      title: "Your pay",
      text: "Your job offer shows how much you can earn. Pay depends on the driving we verify under those terms. Tell Terrax Media if you think a payment is wrong.",
    },
    {
      title: "Who we pay",
      text: "If you drive for yourself, we pay into your checked bank account. Tell us if your bank details change. If you drive for a fleet, we pay the fleet and you ask them for your share. This is settled when you accept a job: joining, changing or leaving a fleet later changes only the jobs you accept after that.",
    },
    {
      title: "What a fleet owner sees",
      text: "If you drive for a fleet, its owner sees your name, whether you are accepted, your car and its plate, and your hours and pay for the jobs they are paid for. They never see your NIN, ID papers, photos, car papers, trips or routes, or what we say about any of them.",
    },
    {
      title: "If a campaign is extended",
      text: "If the campaign is extended, your job continues to the new end date at the same weekly pay. We'll tell you the new date. You can stop on your earlier date instead: tell us in the app by that date, or within 48 hours of our message if that is later.",
    },
    {
      title: "Your trips",
      text: "GPS is tracked only while you are on a trip. Start a trip when you begin driving for the job and end it when you finish. We use trip locations to check driving and report campaign results.",
    },
    {
      title: "The advert on your car",
      text: "Keep the advert on your car for the agreed job. Take care of it and tell Terrax Media if it is damaged, removed or cannot stay on the car. Follow the job instructions for installation, photos and removal.",
    },
    {
      title: "Your details and privacy",
      text: "You agree to our use of your identity documents, contact details, car details, bank details and trip locations to check your application, run trips and pay you. Terrax Media staff review your application and bank details. Contact Terrax Media through Help if you have a question about your information or want to discuss your consent.",
    },
  ],
};
export const DRIVER_AGREEMENT_POINTS = [
  "You work as an independent contractor.",
  "Your job offer shows how much you can earn. Pay depends on the driving we verify.",
  "If you drive for a fleet, we pay the fleet and you ask them for your share. Its owner sees your car, hours and pay, never your papers or trips.",
  "GPS is tracked only while you are on a trip.",
  "Keep the advert on your car for the agreed job. If the campaign is extended, your job continues at the same weekly pay unless you choose to stop on your earlier date.",
  "You agree to our use of your details to check your application, run trips and pay you.",
];
