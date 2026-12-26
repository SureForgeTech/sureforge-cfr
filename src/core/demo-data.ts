import { Store } from './store.js';
import type { StructureNode } from './structure.js';
import type { RawSection } from './xml.js';

export const DEMO_ISSUE_DATE = '2026-10-09';

/**
 * The date of the contractor excerpts' text: the eCFR "up to date as of"
 * date for Titles 32 and 48 (2026-12-22), which is the date the text was
 * read at and the date a live sync records for those titles.
 */
export const DEMO_CONTRACTOR_ISSUE_DATE = '2026-12-22';

/**
 * Curated core Title 38 CFR provisions covering common VA disability rating
 * schedules, service connection rules, and diagnostic criteria for instant
 * offline development and sandboxing.
 */
export const DEMO_SECTIONS: readonly RawSection[] = [
  {
    citation: '3.303',
    kind: 'section',
    heading: 'Principles relating to service connection.',
    chapter: 'I',
    subchapter: 'A',
    part: '3',
    subpart: 'A',
    subjectGroup: null,
    path: '/title:38/chapter:I/part:3/subpart:A',
    text:
      '§ 3.303 Principles relating to service connection.\n\n' +
      '(a) General. Service connection connotes many factors but basically it means that the disability resulted from an injury or disease incurred in or aggravated by active military, naval, or air service.\n\n' +
      '(b) Chronicity and continuity. With chronic disease shown as such in service so as to permit a finding of service connection, subsequent manifestations of the same chronic disease at any later date, however remote, are service connected.\n\n' +
      '(d) Postservice initial diagnosis. Service connection may be granted for disability diagnosed after discharge if all evidence establishes that the disease was incurred during service.',
    markdown:
      '### § 3.303 Principles relating to service connection.\n\n' +
      '(a) **General.** Service connection connotes many factors but basically it means that the disability resulted from an injury or disease incurred in or aggravated by active military, naval, or air service.\n\n' +
      '(b) **Chronicity and continuity.** With chronic disease shown as such in service so as to permit a finding of service connection, subsequent manifestations of the same chronic disease at any later date, however remote, are service connected.\n\n' +
      '(d) **Postservice initial diagnosis.** Service connection may be granted for disability diagnosed after discharge if all evidence establishes that the disease was incurred during service.',
  },
  {
    citation: '4.71a',
    kind: 'section',
    heading: 'Schedule of ratings - musculoskeletal system.',
    chapter: 'I',
    subchapter: 'A',
    part: '4',
    subpart: 'B',
    subjectGroup: null,
    path: '/title:38/chapter:I/part:4/subpart:B',
    text:
      '§ 4.71a Schedule of ratings - musculoskeletal system.\n\n' +
      'Diagnostic Code 5237: Lumbosacral strain.\n' +
      'With forward flexion of the thoracolumbar spine 30 degrees or less: 40%.\n' +
      'With forward flexion of the thoracolumbar spine greater than 30 degrees but not greater than 60 degrees: 20%.\n' +
      'With forward flexion of the thoracolumbar spine greater than 60 degrees but not greater than 85 degrees: 10%.',
    markdown:
      '### § 4.71a Schedule of ratings - musculoskeletal system.\n\n' +
      '| Diagnostic Code | Condition and Disability Rating Criteria | Rating |\n' +
      '| --- | --- | --- |\n' +
      '| 5237 | Lumbosacral strain with forward flexion 30 degrees or less | 40% |\n' +
      '| 5237 | Forward flexion greater than 30 degrees but not greater than 60 degrees | 20% |\n' +
      '| 5237 | Forward flexion greater than 60 degrees but not greater than 85 degrees | 10% |',
  },
  {
    citation: '4.87',
    kind: 'section',
    heading: 'Schedule of ratings - ear.',
    chapter: 'I',
    subchapter: 'A',
    part: '4',
    subpart: 'B',
    subjectGroup: null,
    path: '/title:38/chapter:I/part:4/subpart:B',
    text:
      '§ 4.87 Schedule of ratings - ear.\n\n' +
      'Diagnostic Code 6260: Tinnitus, recurrent.\n' +
      'Persistent as a symptom of head injury, concussion, acoustic trauma, or following otitis media: 10%.\n\n' +
      'Note: A single 10 percent evaluation is assigned for recurrent tinnitus, whether unilateral or bilateral.',
    markdown:
      '### § 4.87 Schedule of ratings - ear.\n\n' +
      '| Diagnostic Code | Disability | Rating |\n' +
      '| --- | --- | --- |\n' +
      '| 6260 | Tinnitus, recurrent (persistent as symptom of acoustic trauma; single rating whether unilateral or bilateral) | 10% |',
  },
  {
    citation: '4.97',
    kind: 'section',
    heading: 'Schedule of ratings - respiratory system.',
    chapter: 'I',
    subchapter: 'A',
    part: '4',
    subpart: 'B',
    subjectGroup: null,
    path: '/title:38/chapter:I/part:4/subpart:B',
    text:
      '§ 4.97 Schedule of ratings - respiratory system.\n\n' +
      'Diagnostic Code 6847: Sleep apnea syndromes (obstructive, central, or mixed).\n' +
      'Chronic respiratory failure with carbon dioxide retention or cor pulmonale, or requires tracheostomy: 100%.\n' +
      'Requires use of breathing assistance device such as continuous airway pressure (CPAP) machine: 50%.\n' +
      'Persistent daytime hypersomnolence: 30%.\n' +
      'Asymptomatic but with documented sleep disorder breathing: 0%.',
    markdown:
      '### § 4.97 Schedule of ratings - respiratory system.\n\n' +
      '| Diagnostic Code | Condition and Disability Criteria | Rating |\n' +
      '| --- | --- | --- |\n' +
      '| 6847 | Sleep apnea syndromes with chronic respiratory failure or tracheostomy | 100% |\n' +
      '| 6847 | Requires use of breathing assistance device such as CPAP machine | 50% |\n' +
      '| 6847 | Persistent daytime hypersomnolence | 30% |\n' +
      '| 6847 | Asymptomatic with documented sleep disorder breathing | 0% |',
  },
  {
    citation: '4.130',
    kind: 'section',
    heading: 'Schedule of ratings for mental disorders.',
    chapter: 'I',
    subchapter: 'A',
    part: '4',
    subpart: 'B',
    subjectGroup: null,
    path: '/title:38/chapter:I/part:4/subpart:B',
    text:
      '§ 4.130 Schedule of ratings for mental disorders.\n\n' +
      'Diagnostic Code 9411: Post-traumatic stress disorder (PTSD).\n\n' +
      'General Rating Formula for Mental Disorders:\n' +
      'Total occupational and social impairment: 100%.\n' +
      'Occupational and social impairment with deficiencies in most areas (suicidal ideation, obsessional rituals, panic attacks): 70%.\n' +
      'Occupational and social impairment with reduced reliability and productivity (flattened affect, panic attacks > once a week): 50%.\n' +
      'Occupational and social impairment with occasional decrease in work efficiency: 30%.\n' +
      'Occupational and social impairment due to mild or transient symptoms: 10%.\n' +
      'Formally diagnosed condition with symptoms not severe enough to interfere with occupational and social functioning: 0%.',
    markdown:
      '### § 4.130 Schedule of ratings for mental disorders.\n\n' +
      '| Rating | General Rating Formula for Mental Disorders (DC 9411 PTSD, depression, anxiety) |\n' +
      '| --- | --- |\n' +
      '| 100% | Total occupational and social impairment (delusions, hallucinations, gross impairment) |\n' +
      '| 70% | Deficiencies in most areas (suicidal ideation, obsessional rituals, frequent panic attacks) |\n' +
      '| 50% | Reduced reliability and productivity (flattened affect, panic attacks > once a week) |\n' +
      '| 30% | Occasional decrease in work efficiency with intermittent periods of inability to perform tasks |\n' +
      '| 10% | Mild or transient symptoms during periods of significant stress |\n' +
      '| 0% | Formally diagnosed condition with symptoms not interfering with functioning |',
  },
];

/**
 * The CONTRACTOR excerpts: real public text, fetched from the eCFR on
 * 2026-12-25 and read with this repository's own XML parser
 * (`src/core/xml.ts`), so every word is the eCFR's own and the text is
 * the one a live `cfr-free update` stores:
 *
 *   https://www.ecfr.gov/api/versioner/v1/full/2026-12-22/title-48.xml
 *   https://www.ecfr.gov/api/versioner/v1/full/2026-12-22/title-32.xml
 *
 * The date of that text is the eCFR "up to date as of" date for both titles,
 * which is the date the demo records for them (DEMO_CONTRACTOR_ISSUE_DATE).
 * The citation line above each body is the demo's own citation line, the
 * same shape as the Title 38 excerpts above; the body under it is the
 * eCFR's text of the whole provision, unabridged and unedited.
 *
 * The headings are stored as a live sync stores them: the parser drops only
 * a `§ <citation>` prefix, and the FAR and DFARS headings carry no `§`,
 * so those two keep their number ("52.204-21 Basic Safeguarding …"). The
 * rows carry no part-level authority notes — the Title 38 rows carry none
 * either — so a demo read answers `statutoryAuthority: []`.
 */
const FAR_CLAUSE_52_204_21 =
  '§ 52.204-21 Basic Safeguarding of Covered Contractor Information Systems.\n\n' +
  'As prescribed in 4.1903, insert the following clause:\n\n' +
  'Extract:\n\n' +
  'Basic Safeguarding of Covered Contractor Information Systems (NOV 2021)\n\n' +
  '(a) Definitions. As used in this clause—\n\n' +
  'Covered contractor information system means an information system that is owned or operated by a contractor that processes, stores, or transmits Federal contract information.\n\n' +
  'Federal contract information means information, not intended for public release, that is provided by or generated for the Government under a contract to develop or deliver a product or service to the Government, but not including information provided by the Government to the public (such as on public Web sites) or simple transactional information, such as necessary to process payments.\n\n' +
  'Information means any communication or representation of knowledge such as facts, data, or opinions, in any medium or form, including textual, numerical, graphic, cartographic, narrative, or audiovisual (Committee on National Security Systems Instruction (CNSSI) 4009).\n\n' +
  'Information system means a discrete set of information resources organized for the collection, processing, maintenance, use, sharing, dissemination, or disposition of information (44 U.S.C. 3502).\n\n' +
  'Safeguarding means measures or controls that are prescribed to protect information systems.\n\n' +
  '(b) Safeguarding requirements and procedures. (1) The Contractor shall apply the following basic safeguarding requirements and procedures to protect covered contractor information systems. Requirements and procedures for basic safeguarding of covered contractor information systems shall include, at a minimum, the following security controls:\n\n' +
  '(i) Limit information system access to authorized users, processes acting on behalf of authorized users, or devices (including other information systems).\n\n' +
  '(ii) Limit information system access to the types of transactions and functions that authorized users are permitted to execute.\n\n' +
  '(iii) Verify and control/limit connections to and use of external information systems.\n\n' +
  '(iv) Control information posted or processed on publicly accessible information systems.\n\n' +
  '(v) Identify information system users, processes acting on behalf of users, or devices.\n\n' +
  '(vi) Authenticate (or verify) the identities of those users, processes, or devices, as a prerequisite to allowing access to organizational information systems.\n\n' +
  '(vii) Sanitize or destroy information system media containing Federal Contract Information before disposal or release for reuse.\n\n' +
  '(viii) Limit physical access to organizational information systems, equipment, and the respective operating environments to authorized individuals.\n\n' +
  '(ix) Escort visitors and monitor visitor activity; maintain audit logs of physical access; and control and manage physical access devices.\n\n' +
  '(x) Monitor, control, and protect organizational communications (i.e., information transmitted or received by organizational information systems) at the external boundaries and key internal boundaries of the information systems.\n\n' +
  '(xi) Implement subnetworks for publicly accessible system components that are physically or logically separated from internal networks.\n\n' +
  '(xii) Identify, report, and correct information and information system flaws in a timely manner.\n\n' +
  '(xiii) Provide protection from malicious code at appropriate locations within organizational information systems.\n\n' +
  '(xiv) Update malicious code protection mechanisms when new releases are available.\n\n' +
  '(xv) Perform periodic scans of the information system and real-time scans of files from external sources as files are downloaded, opened, or executed.\n\n' +
  '(2) Other requirements. This clause does not relieve the Contractor of any other specific safeguarding requirements specified by Federal agencies and departments relating to covered contractor information systems generally or other Federal safeguarding requirements for controlled unclassified information (CUI) as established by Executive Order 13556.\n\n' +
  '(c) Subcontracts. The Contractor shall include the substance of this clause, including this paragraph (c), in subcontracts under this contract (including subcontracts for the acquisition of commercial products or commercial services, other than commercially available off-the-shelf items), in which the subcontractor may have Federal contract information residing in or transiting through its information system.\n\n' +
  '(End of clause)\n\n' +
  '[81 FR 30446, May 16, 2016, as amended at 86 FR 61032, Nov. 4, 2021]';

const DFARS_CLAUSE_252_204_7012 =
  '§ 252.204-7012 Safeguarding Covered Defense Information and Cyber Incident Reporting.\n\n' +
  'As prescribed in 204.7304(c), use the following clause:\n\n' +
  'Extract:\n\n' +
  'Safeguarding Covered Defense Information and Cyber Incident Reporting (MAY 2024)\n\n' +
  '(a) Definitions. As used in this clause—\n\n' +
  'Adequate security means protective measures that are commensurate with the consequences and probability of loss, misuse, or unauthorized access to, or modification of information.\n\n' +
  'Compromise means disclosure of information to unauthorized persons, or a violation of the security policy of a system, in which unauthorized intentional or unintentional disclosure, modification, destruction, or loss of an object, or the copying of information to unauthorized media may have occurred.\n\n' +
  'Contractor attributional/proprietary information means information that identifies the contractor(s), whether directly or indirectly, by the grouping of information that can be traced back to the contractor(s) (e.g., program description, facility locations), personally identifiable information, as well as trade secrets, commercial or financial information, or other commercially sensitive information that is not customarily shared outside of the company.\n\n' +
  'Controlled technical information means technical information with military or space application that is subject to controls on the access, use, reproduction, modification, performance, display, release, disclosure, or dissemination. Controlled technical information would meet the criteria, if disseminated, for distribution statements B through F using the criteria set forth in DoD Instruction 5230.24, Distribution Statements on Technical Documents. The term does not include information that is lawfully publicly available without restrictions.\n\n' +
  'Covered contractor information system means an unclassified information system that is owned, or operated by or for, a contractor and that processes, stores, or transmits covered defense information.\n\n' +
  'Covered defense information means unclassified controlled technical information or other information, as described in the Controlled Unclassified Information (CUI) Registry at http://www.archives.gov/cui/registry/category-list.html, that requires safeguarding or dissemination controls pursuant to and consistent with law, regulations, and Governmentwide policies, and is—\n\n' +
  '(1) Marked or otherwise identified in the contract, task order, or delivery order and provided to the contractor by or on behalf of DoD in support of the performance of the contract; or\n\n' +
  '(2) Collected, developed, received, transmitted, used, or stored by or on behalf of the contractor in support of the performance of the contract.\n\n' +
  'Cyber incident means actions taken through the use of computer networks that result in a compromise or an actual or potentially adverse effect on an information system and/or the information residing therein.\n\n' +
  'Forensic analysis means the practice of gathering, retaining, and analyzing computer-related data for investigative purposes in a manner that maintains the integrity of the data.\n\n' +
  'Information system means a discrete set of information resources organized for the collection, processing, maintenance, use, sharing, dissemination, or disposition of information.\n\n' +
  'Malicious software means computer software or firmware intended to perform an unauthorized process that will have adverse impact on the confidentiality, integrity, or availability of an information system. This definition includes a virus, worm, Trojan horse, or other code-based entity that infects a host, as well as spyware and some forms of adware.\n\n' +
  'Media means physical devices or writing surfaces including, but is not limited to, magnetic tapes, optical disks, magnetic disks, large-scale integration memory chips, and printouts onto which covered defense information is recorded, stored, or printed within a covered contractor information system.\n\n' +
  'Operationally critical support means supplies or services designated by the Government as critical for airlift, sealift, intermodal transportation services, or logistical support that is essential to the mobilization, deployment, or sustainment of the Armed Forces in a contingency operation.\n\n' +
  'Rapidly report means within 72 hours of discovery of any cyber incident.\n\n' +
  'Technical information means technical data or computer software, as those terms are defined in the clause at DFARS 252.227-7013, Rights in Technical Data—Other Than Commercial Products and Commercial Services, regardless of whether or not the clause is incorporated in this solicitation or contract. Examples of technical information include research and engineering data, engineering drawings, and associated lists, specifications, standards, process sheets, manuals, technical reports, technical orders, catalog-item identifications, data sets, studies and analyses and related information, and computer software executable code and source code.\n\n' +
  '(b) Adequate security. The Contractor shall provide adequate security on all covered contractor information systems. To provide adequate security, the Contractor shall implement, at a minimum, the following information security protections:\n\n' +
  '(1) For covered contractor information systems that are part of an information technology (IT) service or system operated on behalf of the Government, the following security requirements apply:\n\n' +
  '(i) Cloud computing services shall be subject to the security requirements specified in the clause 252.239-7010, Cloud Computing Services, of this contract.\n\n' +
  '(ii) Any other such IT service or system (i.e., other than cloud computing) shall be subject to the security requirements specified elsewhere in this contract.\n\n' +
  '(2) For covered contractor information systems that are not part of an IT service or system operated on behalf of the Government and therefore are not subject to the security requirement specified at paragraph (b)(1) of this clause, the following security requirements apply:\n\n' +
  '(i) Except as provided in paragraph (b)(2)(ii) of this clause, the covered contractor information system shall be subject to the security requirements in National Institute of Standards and Technology (NIST) Special Publication (SP) 800-171, “Protecting Controlled Unclassified Information in Nonfederal Information Systems and Organizations” (available via the internet at https://csrc.nist.gov/publications/sp800) in effect at the time the solicitation is issued or as authorized by the Contracting Officer.\n\n' +
  '(ii)(A) The Contractor shall implement NIST SP 800-171, as soon as practical, but not later than December 31, 2017. For all contracts awarded prior to October 1, 2017, the Contractor shall notify the DoD Chief Information Officer (CIO), via email at osd.dibcsia@mail.mil, within 30 days of contract award, of any security requirements specified by NIST SP 800-171 not implemented at the time of contract award.\n\n' +
  '(B) The Contractor shall submit requests to vary from NIST SP 800-171 in writing to the Contracting Officer, for consideration by the DoD CIO. The Contractor need not implement any security requirement adjudicated by an authorized representative of the DoD CIO to be nonapplicable or to have an alternative, but equally effective, security measure that may be implemented in its place.\n\n' +
  "(C) If the DoD CIO has previously adjudicated the contractor's requests indicating that a requirement is not applicable or that an alternative security measure is equally effective, a copy of that approval shall be provided to the Contracting Officer when requesting its recognition under this contract.\n\n" +
  '(D) If the Contractor intends to use an external cloud service provider to store, process, or transmit any covered defense information in performance of this contract, the Contractor shall require and ensure that the cloud service provider meets security requirements equivalent to those established by the Government for the Federal Risk and Authorization Management Program (FedRAMP) Moderate baseline (https://www.fedramp.gov/documents-templates/) and that the cloud service provider complies with requirements in paragraphs (c) through (g) of this clause for cyber incident reporting, malicious software, media preservation and protection, access to additional information and equipment necessary for forensic analysis, and cyber incident damage assessment.\n\n' +
  '(3) Apply other information systems security measures when the Contractor reasonably determines that information systems security measures, in addition to those identified in paragraphs (b)(1) and (2) of this clause, may be required to provide adequate security in a dynamic environment or to accommodate special circumstances (e.g., medical devices) and any individual, isolated, or temporary deficiencies based on an assessed risk or vulnerability. These measures may be addressed in a system security plan.\n\n' +
  '(c) Cyber incident reporting requirement.\n\n' +
  "(1) When the Contractor discovers a cyber incident that affects a covered contractor information system or the covered defense information residing therein, or that affects the contractor's ability to perform the requirements of the contract that are designated as operationally critical support and identified in the contract, the Contractor shall—\n\n" +
  "(i) Conduct a review for evidence of compromise of covered defense information, including, but not limited to, identifying compromised computers, servers, specific data, and user accounts. This review shall also include analyzing covered contractor information system(s) that were part of the cyber incident, as well as other information systems on the Contractor's network(s), that may have been accessed as a result of the incident in order to identify compromised covered defense information, or that affect the Contractor's ability to provide operationally critical support; and\n\n" +
  '(ii) Rapidly report cyber incidents to DoD at https://dibnet.dod.mil.\n\n' +
  '(2) Cyber incident report. The cyber incident report shall be treated as information created by or for DoD and shall include, at a minimum, the required elements at https://dibnet.dod.mil.\n\n' +
  '(3) Medium assurance certificate requirement. In order to report cyber incidents in accordance with this clause, the Contractor or subcontractor shall have or acquire a DoD-approved medium assurance certificate to report cyber incidents. For information on obtaining a DoD-approved medium assurance certificate, see https://public.cyber.mil/eca/.\n\n' +
  '(d) Malicious software. When the Contractor or subcontractors discover and isolate malicious software in connection with a reported cyber incident, submit the malicious software to DoD Cyber Crime Center (DC3) in accordance with instructions provided by DC3 or the Contracting Officer. Do not send the malicious software to the Contracting Officer.\n\n' +
  '(e) Media preservation and protection. When a Contractor discovers a cyber incident has occurred, the Contractor shall preserve and protect images of all known affected information systems identified in paragraph (c)(1)(i) of this clause and all relevant monitoring/packet capture data for at least 90 days from the submission of the cyber incident report to allow DoD to request the media or decline interest.\n\n' +
  '(f) Access to additional information or equipment necessary for forensic analysis. Upon request by DoD, the Contractor shall provide DoD with access to additional information or equipment that is necessary to conduct a forensic analysis.\n\n' +
  '(g) Cyber incident damage assessment activities. If DoD elects to conduct a damage assessment, the Contracting Officer will request that the Contractor provide all of the damage assessment information gathered in accordance with paragraph (e) of this clause.\n\n' +
  '(h) DoD safeguarding and use of contractor attributional/proprietary information. The Government shall protect against the unauthorized use or release of information obtained from the contractor (or derived from information obtained from the contractor) under this clause that includes contractor attributional/proprietary information, including such information submitted in accordance with paragraph (c). To the maximum extent practicable, the Contractor shall identify and mark attributional/proprietary information. In making an authorized release of such information, the Government will implement appropriate procedures to minimize the contractor attributional/proprietary information that is included in such authorized release, seeking to include only that information that is necessary for the authorized purpose(s) for which the information is being released.\n\n' +
  '(i) Use and release of contractor attributional/proprietary information not created by or for DoD. Information that is obtained from the contractor (or derived from information obtained from the contractor) under this clause that is not created by or for DoD is authorized to be released outside of DoD—\n\n' +
  '(1) To entities with missions that may be affected by such information;\n\n' +
  '(2) To entities that may be called upon to assist in the diagnosis, detection, or mitigation of cyber incidents;\n\n' +
  '(3) To Government entities that conduct counterintelligence or law enforcement investigations;\n\n' +
  '(4) For national security purposes, including cyber situational awareness and defense purposes (including with Defense Industrial Base (DIB) participants in the program at 32 CFR part 236); or\n\n' +
  '(5) To a support services contractor (“recipient”) that is directly supporting Government activities under a contract that includes the clause at 252.204-7009, Limitations on the Use or Disclosure of Third-Party Contractor Reported Cyber Incident Information.\n\n' +
  "(j) Use and release of contractor attributional/proprietary information created by or for DoD. Information that is obtained from the contractor (or derived from information obtained from the contractor) under this clause that is created by or for DoD (including the information submitted pursuant to paragraph (c) of this clause) is authorized to be used and released outside of DoD for purposes and activities authorized by paragraph (i) of this clause, and for any other lawful Government purpose or activity, subject to all applicable statutory, regulatory, and policy based restrictions on the Government's use and release of such information.\n\n" +
  '(k) The Contractor shall conduct activities under this clause in accordance with applicable laws and regulations on the interception, monitoring, access, use, and disclosure of electronic communications and data.\n\n' +
  "(l) Other safeguarding or reporting requirements. The safeguarding and cyber incident reporting required by this clause in no way abrogates the Contractor's responsibility for other safeguarding or cyber incident reporting pertaining to its unclassified information systems as required by other applicable clauses of this contract, or as a result of other applicable U.S. Government statutory or regulatory requirements.\n\n" +
  '(m) Subcontracts. The Contractor shall—\n\n' +
  '(1) Include this clause, including this paragraph (m), in subcontracts, or similar contractual instruments, for operationally critical support, or for which subcontract performance will involve covered defense information, including subcontracts for commercial products or commercial services, without alteration, except to identify the parties. The Contractor shall determine if the information required for subcontractor performance retains its identity as covered defense information and will require protection under this clause, and, if necessary, consult with the Contracting Officer; and\n\n' +
  '(2) Require subcontractors to—\n\n' +
  '(i) Notify the prime Contractor (or next higher-tier subcontractor) when submitting a request to vary from a NIST SP 800-171 security requirement to the Contracting Officer, in accordance with paragraph (b)(2)(ii)(B) of this clause; and\n\n' +
  '(ii) Provide the incident report number, automatically assigned by DoD, to the prime Contractor (or next higher-tier subcontractor) as soon as practicable, when reporting a cyber incident to DoD as required in paragraph (c) of this clause.\n\n' +
  '(End of clause)\n\n' +
  '[80 FR 51745, Aug. 26, 2015, as amended at 80 FR 56930, Sept. 21, 2015; 80 FR 81474, Dec. 30, 2015; 81 FR 73000, Oct. 21, 2016; 84 FR 72563, Dec. 31, 2019; 88 FR 6589, Jan. 31, 2023; 89 FR 46821, May 30, 2024]';

const CMMC_SECTION_170_1 =
  '§ 170.1 Purpose.\n\n' +
  '(a) This part describes the Cybersecurity Maturity Model Certification (CMMC) Program of the Department of Defense (DoD) and establishes requirements for defense contractors and subcontractors to implement prescribed cybersecurity standards for safeguarding Federal Contract Information (FCI) and Controlled Unclassified Information (CUI). This part (the CMMC Program) also establishes requirements for conducting an assessment of compliance with the applicable prescribed cybersecurity standard for contractor information systems that: process, store, or transmit FCI or CUI; provide security protections for systems which process, store, or transmit CUI; or are not logically or physically isolated from systems which process, store, or transmit CUI.\n\n' +
  '(b) The CMMC Program provides DoD with a viable means of conducting the volume of assessments necessary to verify contractor and subcontractor implementation of required cybersecurity requirements.\n\n' +
  "(c) The CMMC Program is designed to ensure defense contractors are properly safeguarding FCI and CUI that is processed, stored, or transmitted on defense contractor information systems. FCI and CUI must be protected to meet evolving threats and safeguard nonpublic, unclassified information that supports and enables the warfighter. The CMMC Program provides a consistent methodology to assess a defense contractor's implementation of required cybersecurity requirements. The CMMC Program utilizes the security standards set forth in the 48 CFR 52.204-21; National Institute of Standards and Technology (NIST) Special Publication (SP) 800-171, Basic Safeguarding of Covered Contractor Information Systems, Revision 2, February 2020 (includes updates as of January 28, 2021) (NIST SP 800-171 R2); and selected requirements from the NIST SP 800-172, Enhanced Security Requirements for Protecting Controlled Unclassified Information: A Supplement to NIST Special Publication 800-171, February 2021 (NIST SP 800-172 Feb2021), as applicable (see table 1 to § 170.14(c)(4) for requirements, see § 170.2 for availability of NIST publications).\n\n" +
  '(d) The CMMC Program balances the need to safeguard FCI and CUI and the requirement to share information appropriately with defense contractors in order to develop capabilities for the DoD. The CMMC Program is designed to ensure implementation of cybersecurity practices for defense contractors and to provide DoD with increased assurance that FCI and CUI information will be adequately safeguarded when residing on or transiting contractor information systems.\n\n' +
  '(e) The CMMC Program creates no right or benefit, substantive or procedural, enforceable by law or in equity by any party against the United States, its departments, agencies, or entities, its officers, employees, or agents, or any other person.';

const CMMC_SECTION_170_3 =
  '§ 170.3 Applicability.\n\n' +
  '(a) The requirements of this part apply to:\n\n' +
  '(1) All DoD contract and subcontract awardees that will process, store, or transmit information, in performance of the DoD contract, that meets the standards for FCI or CUI on contractor information systems; and,\n\n' +
  '(2) Private-sector businesses or other entities comprising the CMMC Assessment and Certification Ecosystem, as specified in subpart C of this part.\n\n' +
  '(b) The requirements of this part do not apply to Federal information systems operated by contractors or subcontractors on behalf of the Government.\n\n' +
  '(c) CMMC Program requirements apply to all DoD solicitations and contracts pursuant to which a defense contractor or subcontractor will process, store, or transmit FCI or CUI on unclassified contractor information systems, including those for the acquisition of commercial items (except those exclusively for COTS items) valued at greater than the micro-purchase threshold except under the following circumstances:\n\n' +
  '(1) The procurement occurs during Implementation Phase 1, 2, or 3 as described in paragraph (e) of this section, in which case CMMC Program requirements apply in accordance with the requirements for the relevant phase-in period; or\n\n' +
  '(2) Application of CMMC Program requirements to a procurement or class of procurements may be waived in advance of the solicitation at the discretion of DoD in accordance with all applicable policies, procedures, and approval requirements.\n\n' +
  '(d) DoD Program Managers or requiring activities are responsible for selecting the CMMC Status that will apply for a particular procurement or contract based upon the type of information, FCI or CUI, that will be processed on, stored on, or transmitted through a contractor information system. Application of the CMMC Status for subcontractors will be determined in accordance with § 170.23.\n\n' +
  '(e) DoD is utilizing a phased approach for the inclusion of CMMC Program requirements in solicitations and contracts. Implementation of CMMC Program requirements will occur over four (4) phases:\n\n' +
  '(1) Phase 1. Begins on the effective date of the complementary 48 CFR part 204 CMMC Acquisition final rule. DoD intends to include the requirement for CMMC Statuses of Level 1 (Self) or Level 2 (Self) for all applicable DoD solicitations and contracts as a condition of contract award. DoD may, at its discretion, include the requirement for CMMC Status of Level 1 (Self) or Level 2 (Self) for applicable DoD solicitations and contracts as a condition to exercise an option period on a contract awarded prior to the effective date. DoD may also, at its discretion, include the requirement for CMMC Status of Level 2 (C3PAO) in place of the Level 2 (Self) CMMC Status for applicable DoD solicitations and contracts.\n\n' +
  '(2) Phase 2. Begins one calendar year following the start date of Phase 1. In addition to Phase 1 requirements, DoD intends to include the requirement for CMMC Status of Level 2 (C3PAO) for applicable DoD solicitations and contracts as a condition of contract award. DoD may, at its discretion, delay the inclusion of requirement for CMMC Status of Level 2 (C3PAO) to an option period instead of as a condition of contract award. DoD may also, at its discretion, include the requirement for CMMC Status of Level 3 (DIBCAC) for applicable DoD solicitations and contracts.\n\n' +
  '(3) Phase 3. Begins one calendar year following the start date of Phase 2. In addition to Phase 1 and 2 requirements, DoD intends to include the requirement for CMMC Status of Level 2 (C3PAO) for all applicable DoD solicitations and contracts as a condition of contract award and as a condition to exercise an option period on a contract awarded after the effective date. DoD intends to include the requirement for CMMC Status of Level 3 (DIBCAC) for all applicable DoD solicitations and contracts as a condition of contract award. DoD may, at its discretion, delay the inclusion of requirement for CMMC Status of Level 3 (DIBCAC) to an option period instead of as a condition of contract award.\n\n' +
  '(4) Phase 4, full implementation. Begins one calendar year following the start date of Phase 3. DoD will include CMMC Program requirements in all applicable DoD solicitations and contracts including option periods on contracts awarded prior to the beginning of Phase 4.';

const CMMC_SECTION_170_23 =
  '§ 170.23 Application to subcontractors.\n\n' +
  '(a) CMMC requirements apply to prime contractors and subcontractors throughout the supply chain at all tiers that will process, store, or transmit any FCI or CUI on contractor information systems in the performance of the DoD contract or subcontract. Prime contractors shall comply and shall require subcontractors to comply with and to flow down CMMC requirements, such that compliance will be required throughout the supply chain at all tiers with the applicable CMMC level and assessment type for each subcontract as follows:\n\n' +
  '(1) If a subcontractor will only process, store, or transmit FCI (and not CUI) in performance of the subcontract, then a CMMC Status of Level 1 (Self) is required for the subcontractor.\n\n' +
  '(2) If a subcontractor will process, store, or transmit CUI in performance of the subcontract, then a CMMC Status of Level 2 (Self) is the minimum requirement for the subcontractor.\n\n' +
  '(3) If a subcontractor will process, store, or transmit CUI in performance of the subcontract and the associated prime contract has a requirement for a CMMC Status of Level 2 (C3PAO), then the CMMC Status of Level 2 (C3PAO) is the minimum requirement for the subcontractor.\n\n' +
  '(4) If a subcontractor will process, store, or transmit CUI in performance of the subcontract and the associated prime contract has a requirement for the CMMC Status of Level 3 (DIBCAC), then the CMMC Status of Level 2 (C3PAO) is the minimum requirement for the subcontractor.\n\n' +
  '(b) As with any solicitation or contract, the DoD may provide specific guidance pertaining to flow-down.';

export const DEMO_CONTRACTOR_SECTIONS: readonly RawSection[] = [
  {
    title: 48,
    citation: '52.204-21',
    kind: 'section',
    heading: '52.204-21 Basic Safeguarding of Covered Contractor Information Systems.',
    chapter: '1',
    subchapter: null,
    part: '52',
    subpart: '52.2',
    subjectGroup: null,
    path: '/title:48/chapter:1/subchap:H/part:52/subpart:52.2',
    text: FAR_CLAUSE_52_204_21,
    markdown: '### ' + FAR_CLAUSE_52_204_21,
  },
  {
    title: 48,
    citation: '252.204-7012',
    kind: 'section',
    heading: '252.204-7012 Safeguarding Covered Defense Information and Cyber Incident Reporting.',
    chapter: '2',
    subchapter: null,
    part: '252',
    subpart: '252.2',
    subjectGroup: null,
    path: '/title:48/chapter:2/subchap:H/part:252/subpart:252.2',
    text: DFARS_CLAUSE_252_204_7012,
    markdown: '### ' + DFARS_CLAUSE_252_204_7012,
  },
  {
    title: 32,
    citation: '170.1',
    kind: 'section',
    heading: 'Purpose.',
    chapter: 'I',
    subchapter: null,
    part: '170',
    subpart: 'A',
    subjectGroup: null,
    path: '/title:32/subtitle:A/chapter:I/subchap:G/part:170/subpart:A',
    text: CMMC_SECTION_170_1,
    markdown: '### ' + CMMC_SECTION_170_1,
  },
  {
    title: 32,
    citation: '170.3',
    kind: 'section',
    heading: 'Applicability.',
    chapter: 'I',
    subchapter: null,
    part: '170',
    subpart: 'A',
    subjectGroup: null,
    path: '/title:32/subtitle:A/chapter:I/subchap:G/part:170/subpart:A',
    text: CMMC_SECTION_170_3,
    markdown: '### ' + CMMC_SECTION_170_3,
  },
  {
    title: 32,
    citation: '170.23',
    kind: 'section',
    heading: 'Application to subcontractors.',
    chapter: 'I',
    subchapter: null,
    part: '170',
    subpart: 'D',
    subjectGroup: null,
    path: '/title:32/subtitle:A/chapter:I/subchap:G/part:170/subpart:D',
    text: CMMC_SECTION_170_23,
    markdown: '### ' + CMMC_SECTION_170_23,
  },
];

/**
 * One node of a demo tree.
 *
 * The label carries the demo marker, so every row a reader sees in the
 * browser says what it is.
 */
const demoNode = (
  type: string,
  identifier: string,
  label: string,
  children: readonly StructureNode[] = [],
): StructureNode => ({ type, identifier, label, children });

/**
 * The section nodes of ONE subpart, derived from the demo provisions
 * themselves: every provision whose own part and subpart match becomes a
 * child of that subpart.
 *
 * The tree cannot drift from the excerpts it points at: a subpart with no
 * section child is a dead end in Browse, and a section child with no
 * provision opens nothing. Deriving the children keeps the two in step.
 */
const demoSectionNodes = (
  sections: readonly RawSection[],
  part: string,
  subpart: string,
): readonly StructureNode[] =>
  sections
    .filter((section) => section.part === part && section.subpart === subpart)
    .map((section) => {
      // The label is the eCFR's own display form, `§ <citation> <heading>`,
      // with the citation written once even where the stored heading keeps
      // its number (the FAR and DFARS headings).
      const heading = section.heading.startsWith(`${section.citation} `)
        ? section.heading
        : `${section.citation} ${section.heading}`;
      return demoNode('section', section.citation, `§ ${heading} (demo)`);
    });

/**
 * The Title 38 demo tree, derived from the demo provisions' own paths and
 * subparts: browse works, down to every excerpt.
 */
const DEMO_STRUCTURE = demoNode(
  'title',
  '38',
  'Title 38 — Pensions, Bonuses, and Veterans\u2019 Relief (demo)',
  [
    demoNode('chapter', 'I', 'Chapter I — Department of Veterans Affairs (demo)', [
      demoNode('part', '3', 'Part 3 — Adjudication (demo)', [
        demoNode(
          'subpart',
          'A',
          'Subpart A — Pension, Compensation, and Dependency (demo)',
          demoSectionNodes(DEMO_SECTIONS, '3', 'A'),
        ),
      ]),
      demoNode('part', '4', 'Part 4 — Schedule for Rating Disabilities (demo)', [
        demoNode(
          'subpart',
          'B',
          'Subpart B — Disability Ratings (demo)',
          demoSectionNodes(DEMO_SECTIONS, '4', 'B'),
        ),
      ]),
    ]),
  ],
);

/** The Title 32 contractor excerpts, the ones the Title 32 tree points at. */
const DEMO_CONTRACTOR_SECTIONS_32 = DEMO_CONTRACTOR_SECTIONS.filter(
  (section) => section.title === 32,
);

/** The Title 48 contractor excerpts, the ones the Title 48 tree points at. */
const DEMO_CONTRACTOR_SECTIONS_48 = DEMO_CONTRACTOR_SECTIONS.filter(
  (section) => section.title === 48,
);

/**
 * The contractor demo trees, one per title, in the shape browse reads:
 * title, subtitle, chapter, subchapter, part, subpart, section. The labels
 * are the eCFR's own (structure JSON of 2026-12-22) with the demo marker
 * added.
 *
 * The two trees are written with the demoNode helper because a literal tree
 * of the same shape costs more lines than the regulation text it points at.
 * Each subpart's section children are derived from the excerpts themselves,
 * so every indexed provision is reachable by browsing down to it.
 */
const DEMO_CONTRACTOR_STRUCTURE_32 = demoNode('title', '32', 'Title 32 — National Defense (demo)', [
  demoNode('subtitle', 'A', 'Subtitle A — Department of Defense (demo)', [
    demoNode('chapter', 'I', 'Chapter I — Office of the Secretary of Defense (demo)', [
      demoNode('subchapter', 'G', 'Subchapter G — Defense Contracting (demo)', [
        demoNode(
          'part',
          '170',
          'Part 170 — Cybersecurity Maturity Model Certification (CMMC) Program (demo)',
          [
            demoNode(
              'subpart',
              'A',
              'Subpart A — General Information (demo)',
              demoSectionNodes(DEMO_CONTRACTOR_SECTIONS_32, '170', 'A'),
            ),
            demoNode(
              'subpart',
              'D',
              'Subpart D — Key Elements of the CMMC Program (demo)',
              demoSectionNodes(DEMO_CONTRACTOR_SECTIONS_32, '170', 'D'),
            ),
          ],
        ),
      ]),
    ]),
  ]),
]);

const DEMO_CONTRACTOR_STRUCTURE_48 = demoNode(
  'title',
  '48',
  'Title 48 — Federal Acquisition Regulations System (demo)',
  [
    demoNode('chapter', '1', 'Chapter 1 — Federal Acquisition Regulation (demo)', [
      demoNode('subchapter', 'H', 'Subchapter H — Clauses and Forms (demo)', [
        demoNode('part', '52', 'Part 52 — Solicitation Provisions and Contract Clauses (demo)', [
          demoNode(
            'subpart',
            '52.2',
            'Subpart 52.2 — Text of Provisions and Clauses (demo)',
            demoSectionNodes(DEMO_CONTRACTOR_SECTIONS_48, '52', '52.2'),
          ),
        ]),
      ]),
    ]),
    demoNode(
      'chapter',
      '2',
      'Chapter 2 — Defense Acquisition Regulations System, Department of Defense (demo)',
      [
        demoNode('subchapter', 'H', 'Subchapter H — Clauses and Forms (demo)', [
          demoNode(
            'part',
            '252',
            'Part 252 — Solicitation Provisions and Contract Clauses (demo)',
            [
              demoNode(
                'subpart',
                '252.2',
                'Subpart 252.2 — Text of Provisions and Clauses (demo)',
                demoSectionNodes(DEMO_CONTRACTOR_SECTIONS_48, '252', '252.2'),
              ),
            ],
          ),
        ]),
      ],
    ),
  ],
);

/** Open an in-memory SQLite store populated with the demo provisions. */
export function openDemoStore(): Store {
  const store = Store.open(':memory:');
  // One title per rebuild: each title keeps its own issue date and its own
  // structure tree, and one title's rows never disturb another's.
  store.replaceTitleWithBaseline(
    38,
    DEMO_SECTIONS,
    DEMO_ISSUE_DATE,
    {
      issue_date: DEMO_ISSUE_DATE,
      // The key the freshness surfaces actually read is `parser_version`
      // (underscore) — the dashed form reported null on /health, and the
      // missing structure_json made /api/v1/browse 404 (review finding F13).
      parser_version: 'vibe-demo-v1',
      structure_json: JSON.stringify(DEMO_STRUCTURE),
      'title.38.structure_json': JSON.stringify(DEMO_STRUCTURE),
    },
    () => undefined,
  );
  store.replaceTitleWithBaseline(
    32,
    DEMO_CONTRACTOR_SECTIONS.filter((section) => section.title === 32),
    DEMO_CONTRACTOR_ISSUE_DATE,
    {
      parser_version: 'vibe-demo-v1',
      'title.32.structure_json': JSON.stringify(DEMO_CONTRACTOR_STRUCTURE_32),
    },
    () => undefined,
  );
  store.replaceTitleWithBaseline(
    48,
    DEMO_CONTRACTOR_SECTIONS.filter((section) => section.title === 48),
    DEMO_CONTRACTOR_ISSUE_DATE,
    {
      parser_version: 'vibe-demo-v1',
      'title.48.structure_json': JSON.stringify(DEMO_CONTRACTOR_STRUCTURE_48),
    },
    () => undefined,
  );
  return store;
}
