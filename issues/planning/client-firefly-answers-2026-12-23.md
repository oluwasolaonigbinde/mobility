# Client answers on Firefly ("Cardvert & Firefly 2", received 23 Dec 2026)

The client's reply to the Firefly and Cardvert comparison sent in November,
with what the owner decided about it on 23 Dec 2026 (D224). Work and open
questions are tracked in [requests.md](../../docs/requests.md), REQ-403 to
REQ-422; current rules are in
[client-decisions.md](../../docs/client-decisions.md). The client's own words
are at the end of this file.

## The owner's steer (23 Dec 2026)

- **Copy Firefly where the client is silent or unclear. Follow the client
  where he asks for something different.** Most clarifying questions are
  therefore not needed.
- **Driver pay is by hours.** The client's points 5 and 14 say hours and point
  13 says miles; Firefly pays by hours. The owner confirmed ("Yep exactly").
- **Leave these untouched until the client confirms** ("maybe we'll just leave
  these untouched pending client confirmation and build the rest"): GPS
  trackers, viewer counting, online adverts, refund rules, automatic prices.
  The owner does not want to build twice and doubts the client will buy
  trackers or data for the pilot.
- **Leave nothing else for later.** Everything the client asked for clearly is
  in the build, done in batches, efficiently and with clean code, by a
  separate orchestrator session.

## Each point and what happens to it

"Reading" marks our interpretation where the client's words leave room; the
client has not confirmed readings one by one.

| Point | What it means for Cardvert | Outcome |
| --- | --- | --- |
| 1, 3, 25 | No digital screens now. If ever, on top of the car. | No change |
| 2 | One advertiser per car. Online adverts afterwards. | First part no change; online adverts REQ-420 |
| 4, 7 | Cardvert owns, fits and repairs the wraps. Free car painting after 12 campaigns. | Painting REQ-410; ownership belongs in the driver agreement text (REQ-032) |
| 5 | Advertisers are not charged by viewers. Drivers must complete 40 hours a week, any hours on any day; fewer hours, less pay. | First part no change; pay REQ-408 |
| 6, 8, 29 | Single drivers own their cars. Fleet companies may join too. Reading: the fleet owner is paid and settles with the drivers. | REQ-409 |
| 9 | Accept drivers at once when they meet the criteria; no three-week trial; car from 2010 upwards. Reading: staff still check documents first. | REQ-403, REQ-404 |
| 10 | Wrap fitted within 72 hours of approval. Reading: counted from the driver accepting the campaign. | REQ-413 |
| 11 | Advertisers and drivers register themselves and book online; follow the GetSeen system; support only when needed. | Registration REQ-406; automatic prices REQ-416; GetSeen's way of registering and booking REQ-432 |
| 12 | GPS tracker in the car, connected to the driver's app, besides the app's own tracking. | Waits: REQ-418 |
| 13, 14 | Weekly pay, never above 40 hours, nothing for extra, only in the campaign area. | REQ-408 |
| 15, 17, 18, 19 | Keep clear pay, privacy, photo proof and design approval. | No change |
| 16, 31 | Keep the QR code for extra tracking; advertisers are not told the scan count. Reading: only staff see it. | REQ-407 |
| 20 | Design change on a running campaign if the advertiser pays for printing and fitting. No cancellation and no refund, even when Cardvert cancels. | Design change REQ-411; refunds wait: REQ-421 |
| 21 | Everyone can see that trips are checked. Not how, and not driver pay. | REQ-414 |
| 22 | Driver help only in the app, and quick. | No change: help is already inside Cardvert |
| 23 | No promised number of cars or days, unless the advertiser chooses it and the payment doubles. Reading: the whole price doubles, and a shortfall is made up by running longer for free, as Firefly does. | REQ-412 |
| 24 | No campaign starts before full payment; no half payments. | Prepaid campaigns already work this way; pay-later credit is REQ-422 |
| 26 | Match drivers to the areas where they usually drive. No trial. | REQ-405 |
| 27 | Ask questions and documents before acceptance, not after starting. Reading: renewals of expired papers and weekly car photos continue. | REQ-405 |
| 28 | No waiting list; a driver is paid only once a campaign is running on their car; say so clearly. | REQ-404 |
| 30 | Count viewers by Bluetooth in the driver's app, or a dash cam. | Waits: REQ-419 |
| 32, 33 | Send online adverts to phones that were near the car. | Waits: REQ-420 |
| 34 | No 10% to charity or government. | No change |

## Things a builder must know

- **Readings on pay (REQ-408):** time counts while a trip is running, inside a
  main area, with the existing rule that a stop over five minutes stops
  counting. Miles are still recorded and shown but do not set pay. The weekly
  amount is a client value and stays unset, so pay fails closed until it is
  given (REQ-415). It replaces the ₦10,000 / 70-mile day rate (D39, D43), the
  daily automatic payout (D43e, D111) and the values in REQ-048. Paying one
  weekly amount per driver may also settle REQ-361.
- **Fleets (REQ-409)** reverse Q23. Every driver is still identity-checked; the
  verified bank account is the fleet owner's.
- **Guaranteed cars (REQ-412)** need a campaign to run longer. Extending a
  campaign does not extend its jobs today (REQ-397).
- **QR scans (REQ-407)** appear on the campaign and in reports today (D122,
  D123). Reports already issued keep their contents.
- **Design changes (REQ-411)** amend the artwork lock after production starts
  (D116).
- **Self-registration (REQ-406)** replaces the operator-led rule (D1, D130,
  D185). The original proposal already listed advertiser registration.
- Fleets, trackers, Bluetooth and dash cams are not in the original proposal.
  The owner should agree cost and time with the client for them.

## What we found out

- **Bluetooth:** our November research found no evidence that Firefly counts
  viewers by Bluetooth; it appears only in its patents. Firefly uses phone
  location data from outside companies. Many phones do not show up to a
  Bluetooth scan and their addresses change, so it cannot give a reliable
  count or reach a phone with adverts later. A dash cam would film the public.
- **Phone location data in Nigeria:** MTN Nigeria advertises
  [location-based adverts](https://www.mtn.ng/mobile-ads/) to its own opt-in
  customers. [Irys](https://datarade.ai/data-products/real-time-historical-mobile-location-data-gps-africa-irys)
  and [Azira through GapMaps](https://datarade.ai/data-products/gapmaps-foot-traffic-data-by-azira-global-foot-traffic-data-gapmaps)
  list Nigeria; one Irys Africa listing starts at $5,000. These are the
  sellers' own claims; nobody has been contacted.
- **Consent:** direct marketing needs consent under the
  [2025 directive to the Data Protection Act](https://www.mondaq.com/nigeria/privacy-protection/1700306/gaid-2025-unpacked-series-ii-data-protection-officers-mandatory-consents-and-emerging-technologies)
  (a law firm's summary; the lawyer must confirm).
- **Refunds:** the Enugu High Court held a "no refund after payment" policy
  [void under the consumer protection Act](https://fccpc.gov.ng/lagos-enugu-judgments-reinforce-consumer-protection-under-fccpa-tunji-bello/).
  That was a consumer's case; whether it covers business customers is not
  established.
- **GetSeen:** it is [www.trygetseen.com](https://www.trygetseen.com), a
  billboard booking site (owner, 28 Dec 2026). A person chooses Advertiser or
  Screen Owner, registers with an emailed code, picks screens with their prices
  or a ready-made package, uploads the advert, pays, and GetSeen reviews it
  after payment. Cardvert now follows it where that fits car wraps (REQ-432).
- **Fallback for online adverts:** Facebook, Instagram and Google adverts
  shown in the campaign's areas, set up by hand for the pilot.

## Message for the client (drafted 23 Dec 2026, not sent by us)

> Good day. Thank you for the document. It is clear, and we will follow Firefly except where you asked for something different.
>
> We need three things from you:
>
> 1. How much should a driver get for a full 40-hour week?
> 2. What are your prices for advertisers: per car, printing, fitting and any other charges?
> 3. (Answered: www.trygetseen.com.)
>
> Please also confirm these three:
>
> 4. A GPS tracker must be bought and fitted in every car. Can we run the pilot with only the driver's app for now?
> 5. From our research, Firefly does not use Bluetooth to count viewers or send them adverts. It uses phone location data from other companies. This would cost money, and your lawyer must confirm it is allowed. Can we run the pilot without it for now?
> 6. If Cardvert itself cancels a paid campaign, can we refund the part that did not run? A Nigerian court has ruled against a "no refund" policy before, so please ask your lawyer.
>
> Thank you.

## The client's document, in his own words

> Firefly : Screens & Car wraps
> Cardvert : Car wraps ( screens on cars in the long run)
> The only similarity as at now is the Car wraps.
>
> Implement firefly system of operation but exclude and change only the following;
> 1. No digital screens on the roofs of taxis/cars.
> 2. Many advertisers should not share each wrap on one car at a time. (Each advertiser to their own car wrap on each cars) and retarget online I.e, running online Ad afterwords
> 3. If at all we must have digital screens, let it be ontop of the car like e.g cars.
> 4. Note developer on paragraph 2: Cardvert drivers doesn’t own wraps on cars. Cardvert company does.
> 5. Cardvert will not charge advertiser based on the number of people who are thought to have seen the advert. But Cardvert will pay drivers for the hours/distance they drive in the campaign area. E.g Firefly does and charge exactly like bolt. Mr Somto refused to that particular system of payment. Rider must complete 40hours in a week and payment will be disburse accordingly (any hour they want to cover in a day is their concern , so far as they complete the 40hours in a week) and weekly. That is to say drivers pay is 4times a month. If by any chance any driver don’t drive up to 40hours in a week, they will be sub charged and paid according to the hours they worked.
> 6. Cardvert drivers will own their car
> 7. Yes Cardvert owns the wrap, fix them and also repair them. Note: Drivers will get free car painting when he has done 12 campaigns
> 8. We will work with fleet companies and we will work with single drivers applying.
> 9. Cardvert won’t track new driver for three weeks before being accepted. We accept drivers immediately they apply and meet the criteria’s.Also, note ; The car must be from 2010 upwards.
> 10. The wait for our wraps and screen won’t be up to 6months. It will be within 72hours maximum after approval.
> 11. Firefly website is like a brochure is not for advertisers to book. Their advertisers don’t book online. ( It has one contact form. It has no login, no sign-up and no booking page. Advertisers talk to Firefly's sales staff and sign an order) But Cardvert advertisers and drivers must book online.  Cardvert only does online registration, (e.g, USE GETSEEN SYSTEM FOR ADVERTISER & DRIVERS HERE) let advertisers and drivers register themselves. It’s only when an advertiser and driver needs a support they can reach out to customers support. THE SYSTEM SHOULD BE AUTOMATED.
> 12. Firefly is by GPS on screens & Driver app). So No GPS directly on our car wraps for tracking, But there would be GPS tracking on the drivers car and tracking on the Drivers app. That is, TRACKING ON DRIVER’S APP AND THE GPS TRACKING ON CAR, WHICH IT SHOULD BE CONNECTED TO THE APP.
> 13. Drivers payment schedule on firefly is every 2weeks for hours driven, while Cardvert should be weekly driver pay and for miles (distance) covered each week, and not more than 40hrs per week.
> 14. Cardvert won’t pay drivers for extra miles they cover and there is a fix rate. Drivers pay must be based on 40hours per week. (Firefly pays on according to how many hours they drive, and they don’t have a rate for mile and monthly) Firefly pays for hours on the road, wherever the car is but Cardvert won’t do this.
> 15. Keep the “clear pay” clause on Cardvert
> 16. Under the clause; of “what the advertisers can see online”. (Advertiser should not tell how many people scanned the QR code on the wrap.  use firefly
> 17. Keep the both clear “privacy” clause on “Cardvert & Firefly”.
> 18. Keep the clause on “Proof that the advert is on the car” on cardvert system.
> 19. Firefly work with advertiser on emails by asking them to send files. Keep and use the already existing system on cardvert under the “Approving the design” clause
> 20. Advertiser can ask for changes when a campaign is already running (that is changing of design - and it’s only if advertiser pay extra for the printing & installation). Also, There should be no cancellation of campaign order and payment. No refund ones campaign has been approved and payed. Unless the Cardvert decides on the campaign cancellation by itself but there won’t be any refund (follow firefly system ).
> 21. Checking that trips are real” should be shown to admin, drivers and advertisers. But the drivers pay should not be made public too same as firefly-( Firefly does not say in public how it checks drivers' hours. So same should be for Cardvert ).
> 22. Help for drivers should only be on app, and payment on campaign and the help support shouldn’t be slow like firefly.
> 23. For Cardvert; quotation will not promise any number of cars for a number of days. Unless the advertiser choose it, and the payment doubles.
> 24. Yes a campaign should not start until payment has arrived. And no half payment should be made. Don’t use firefly system here.
> 25. Even though we want to implement our screens on car. Multiple advertiser advertisement shows at a time. Use, firefly system that shows different advertiser advertisement on one screen as it moves. (IGNORE; AS ITS WRAP WE ARE USING FOR NOW, it’s only for clarity).
> 26. Yes Cardvert could look at where each driver usually goes. It could then match drivers to the area an advertiser wants. But it should not put drivers on trials before accepting them. NO TRIAL PERIOD.
> 27. Let admin ask drivers questions and documents, but not after they have started. It should be asked at the initial stage before acceptance.
> 28. No driver waiting list. Drivers should be accepted immediately they apply and meet a criteria and is when a campaign starts running and is approved for their car that’s when a driver is paid. Please states this clearly.
> 29. Firefly works with fleet (agents with cars to do same business and pay the owner with different drivers instead of paying just 1 driver). Let Cardvert do same thing.
> Firefly does both single driver and fleet owners. Cardvert will also do fleet owners & single driver.
> 30. Counting viewers should be based on firefly system. Firefly system is easy to get in Nigeria. That is the use of BLUETOOTH through the driver app. or incorporate DASH CAM over camera tracking).
> 31. On the clause of “showing that an advert worked” keep Cardvert system. Don’t use firefly system here. ( lwe will only implement a QR CODE just to show for extra tracking of people that saw it ).
> 32. Firefly can note which phones were near a screen while an advert played. The advertiser can then send adverts to those phones. (Online Retargeting) Also, implement this for Cardvert.
> 33. Cardvert should also use the phone data of people on the street. Following people up after seeing an advert. “Use firefly system.” THE NIGERIA LAW APPLIES and already it’s an existing LAW.
> 34. Cardvert should not give any 10% to charity or give any 10% to government (don’t implement).
