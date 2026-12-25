/** The agreement a fleet owner accepts with their first bank details. The server knows its
 * version (D235). Published wording is immutable; REQ-032 tracks the lawyer's review. */
export const FLEET_AGREEMENT_VERSION = "1";
export const FLEET_AGREEMENT = [
  {
    title: "The advert on your cars",
    text: "Your drivers accept jobs in Cardvert themselves. You agree that a car on a job carries the campaign's advert for the job's dates, and that it is fitted, photographed and removed as the job says. If a campaign is extended, the job continues to the new end date at the same weekly pay unless the driver chooses to stop on their earlier date.",
  },
  {
    title: "Being paid",
    text: "We pay you for the jobs your drivers accept while they are in your fleet, also when a driver leaves afterwards. Pay depends on the driving we verify. We pay into the bank account you send us, once we have checked it: usually on Monday, for the week that ended on Sunday, with one transfer for each driver. If we paid too much, we take it back from your later pay.",
  },
  {
    title: "Your drivers' share",
    text: "You agree each driver's share with them and pay it yourself. Terrax Media does not pay your drivers for these jobs and is not part of what you agree with them.",
  },
  {
    title: "Privacy",
    text: "You see your drivers' names, whether they are accepted, their cars and plates, and their hours and pay for your jobs. Use this only to run your fleet. We do not show you their ID or car papers, photos, trips or routes. We use your company, contact and bank details to check your account and pay you.",
  },
];
