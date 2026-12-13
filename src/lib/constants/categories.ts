export interface CategoryBookingConfig {
  bookingCtaLabel: string;
  serviceSectionTitle: string;
  notesLabel: string;
  notesPlaceholder: string;
}

const DEFAULT_CONFIG: CategoryBookingConfig = {
  bookingCtaLabel: "Schedule Appointment",
  serviceSectionTitle: "Available Services",
  notesLabel: "Notes for provider (optional)",
  notesPlaceholder: "Share any helpful details before your appointment.",
};

const CATEGORY_CONFIG_MAP: Record<string, CategoryBookingConfig> = {
  "clinics-healthcare": {
    bookingCtaLabel: "Book Medical Visit",
    serviceSectionTitle: "Consultations & Care Services",
    notesLabel: "Visit reason or symptoms (optional)",
    notesPlaceholder: "Briefly describe the reason for your visit.",
  },
  "salons-barbershops": {
    bookingCtaLabel: "Book Styling Session",
    serviceSectionTitle: "Salon & Grooming Menu",
    notesLabel: "Style preferences (optional)",
    notesPlaceholder: "Mention hair length, treatment notes, or stylist preference.",
  },
  "restaurants-dining": {
    bookingCtaLabel: "Reserve Table / Seating",
    serviceSectionTitle: "Dining & Seating Options",
    notesLabel: "Party size & dietary notes (optional)",
    notesPlaceholder: "e.g., Party of 4, high chair needed, allergy notes.",
  },
  "legal-consulting": {
    bookingCtaLabel: "Schedule Consultation",
    serviceSectionTitle: "Advisory & Consultation Packages",
    notesLabel: "Topic or matter summary (optional)",
    notesPlaceholder: "Summarize what you would like to discuss.",
  },
  "fitness-studios": {
    bookingCtaLabel: "Reserve Session / Class",
    serviceSectionTitle: "Training Sessions & Classes",
    notesLabel: "Fitness goals or equipment notes (optional)",
    notesPlaceholder: "Share experience level, injuries, or session goals.",
  },
  "wellness-therapy": {
    bookingCtaLabel: "Book Wellness Session",
    serviceSectionTitle: "Therapies & Treatments",
    notesLabel: "Preferences or focus areas (optional)",
    notesPlaceholder: "Let your practitioner know of any focus areas.",
  },
};

export function getCategoryBookingConfig(
  categorySlug: string | null | undefined,
): CategoryBookingConfig {
  if (!categorySlug) return DEFAULT_CONFIG;
  return CATEGORY_CONFIG_MAP[categorySlug] ?? DEFAULT_CONFIG;
}
