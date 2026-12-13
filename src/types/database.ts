export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type BusinessStatus =
  | "pending_verification"
  | "active"
  | "suspended"
  | "archived";

export type MemberRole = "owner" | "staff";

export type InviteStatus = "pending" | "accepted" | "revoked" | "expired";

export type ServiceMode = "appointment_only" | "queue_only" | "both";

export type AppointmentStatus =
  | "pending"
  | "confirmed"
  | "checked_in"
  | "in_progress"
  | "completed"
  | "cancelled"
  | "no_show";

export type QueueSessionStatus = "open" | "paused" | "closed";

export type QueueTicketStatus =
  | "waiting"
  | "called"
  | "serving"
  | "completed"
  | "skipped"
  | "no_show"
  | "cancelled";

export type QueueSource =
  | "walk_in_qr"
  | "walk_in_online"
  | "walk_in_desk"
  | "appointment_checkin";

export type NotificationChannel = "in_app" | "email";

export type OutboxStatus = "pending" | "processing" | "sent" | "failed";

export type Database = {
  public: {
    Tables: {
      appointments: {
        Row: {
          id: string;
          business_id: string;
          service_id: string;
          staff_id: string;
          customer_id: string | null;
          customer_name: string;
          customer_email: string;
          customer_phone: string | null;
          service_name_snapshot: string;
          price_snapshot: number;
          currency_snapshot: string;
          start_at: string;
          end_at: string;
          blocked_start_at: string;
          blocked_end_at: string;
          status: AppointmentStatus;
          booking_code: string;
          checkin_token: string;
          notes: string | null;
          cancellation_reason: string | null;
          cancelled_by: string | null;
          cancelled_at: string | null;
          checked_in_at: string | null;
          started_at: string | null;
          completed_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          business_id: string;
          service_id: string;
          staff_id: string;
          customer_id?: string | null;
          customer_name: string;
          customer_email: string;
          customer_phone?: string | null;
          service_name_snapshot: string;
          price_snapshot?: number;
          currency_snapshot?: string;
          start_at: string;
          end_at: string;
          blocked_start_at: string;
          blocked_end_at: string;
          status?: AppointmentStatus;
          booking_code: string;
          checkin_token?: string;
          notes?: string | null;
          cancellation_reason?: string | null;
          cancelled_by?: string | null;
          cancelled_at?: string | null;
          checked_in_at?: string | null;
          started_at?: string | null;
          completed_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          business_id?: string;
          service_id?: string;
          staff_id?: string;
          customer_id?: string | null;
          customer_name?: string;
          customer_email?: string;
          customer_phone?: string | null;
          service_name_snapshot?: string;
          price_snapshot?: number;
          currency_snapshot?: string;
          start_at?: string;
          end_at?: string;
          blocked_start_at?: string;
          blocked_end_at?: string;
          status?: AppointmentStatus;
          booking_code?: string;
          checkin_token?: string;
          notes?: string | null;
          cancellation_reason?: string | null;
          cancelled_by?: string | null;
          cancelled_at?: string | null;
          checked_in_at?: string | null;
          started_at?: string | null;
          completed_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "appointments_business_id_fkey";
            columns: ["business_id"];
            isOneToOne: false;
            referencedRelation: "businesses";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "appointments_business_id_service_id_fkey";
            columns: ["business_id", "service_id"];
            isOneToOne: false;
            referencedRelation: "services";
            referencedColumns: ["business_id", "id"];
          },
          {
            foreignKeyName: "appointments_business_id_staff_id_fkey";
            columns: ["business_id", "staff_id"];
            isOneToOne: false;
            referencedRelation: "business_members";
            referencedColumns: ["business_id", "id"];
          },
          {
            foreignKeyName: "appointments_customer_id_fkey";
            columns: ["customer_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      audit_logs: {
        Row: {
          id: number;
          business_id: string | null;
          actor_id: string | null;
          action: string;
          target_type: string;
          target_id: string;
          metadata: Json;
          created_at: string;
        };
        Insert: {
          id?: never;
          business_id?: string | null;
          actor_id?: string | null;
          action: string;
          target_type: string;
          target_id: string;
          metadata?: Json;
          created_at?: string;
        };
        Update: {
          id?: never;
          business_id?: string | null;
          actor_id?: string | null;
          action?: string;
          target_type?: string;
          target_id?: string;
          metadata?: Json;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "audit_logs_business_id_fkey";
            columns: ["business_id"];
            isOneToOne: false;
            referencedRelation: "businesses";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "audit_logs_actor_id_fkey";
            columns: ["actor_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      business_public_profiles: {
        Row: {
          id: string;
          category_id: string | null;
          name: string;
          slug: string;
          description: string | null;
          phone: string | null;
          email: string | null;
          address_line1: string | null;
          city: string | null;
          state: string | null;
          postal_code: string | null;
          country: string | null;
          timezone: string;
          logo_url: string | null;
          slot_interval_minutes: number;
          min_booking_notice_minutes: number;
          max_booking_advance_days: number;
          cancellation_cutoff_minutes: number;
          checkin_window_before_minutes: number;
          checkin_grace_after_minutes: number;
          walk_in_queue_enabled: boolean;
          prioritize_checked_in_appointments: boolean;
          require_account_for_booking: boolean;
          cover_image_url: string | null;
          auto_confirm_bookings: boolean;
        };
        Insert: {
          id: string;
          category_id?: string | null;
          name: string;
          slug: string;
          description?: string | null;
          phone?: string | null;
          email?: string | null;
          address_line1?: string | null;
          city?: string | null;
          state?: string | null;
          postal_code?: string | null;
          country?: string | null;
          timezone: string;
          logo_url?: string | null;
          slot_interval_minutes: number;
          min_booking_notice_minutes: number;
          max_booking_advance_days: number;
          cancellation_cutoff_minutes: number;
          checkin_window_before_minutes: number;
          checkin_grace_after_minutes: number;
          walk_in_queue_enabled: boolean;
          prioritize_checked_in_appointments: boolean;
          require_account_for_booking: boolean;
          cover_image_url?: string | null;
          auto_confirm_bookings: boolean;
        };
        Update: {
          id?: string;
          category_id?: string | null;
          name?: string;
          slug?: string;
          description?: string | null;
          phone?: string | null;
          email?: string | null;
          address_line1?: string | null;
          city?: string | null;
          state?: string | null;
          postal_code?: string | null;
          country?: string | null;
          timezone?: string;
          logo_url?: string | null;
          slot_interval_minutes?: number;
          min_booking_notice_minutes?: number;
          max_booking_advance_days?: number;
          cancellation_cutoff_minutes?: number;
          checkin_window_before_minutes?: number;
          checkin_grace_after_minutes?: number;
          walk_in_queue_enabled?: boolean;
          prioritize_checked_in_appointments?: boolean;
          require_account_for_booking?: boolean;
          cover_image_url?: string | null;
          auto_confirm_bookings?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: "business_public_profiles_id_fkey";
            columns: ["id"];
            isOneToOne: true;
            referencedRelation: "businesses";
            referencedColumns: ["id"];
          },
        ];
      };
      business_closures: {
        Row: {
          id: string;
          business_id: string;
          closure_date: string;
          reason: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          business_id: string;
          closure_date: string;
          reason?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          business_id?: string;
          closure_date?: string;
          reason?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "business_closures_business_id_fkey";
            columns: ["business_id"];
            isOneToOne: false;
            referencedRelation: "businesses";
            referencedColumns: ["id"];
          },
        ];
      };
      business_hours: {
        Row: {
          id: string;
          business_id: string;
          day_of_week: number;
          is_closed: boolean;
          open_time: string | null;
          close_time: string | null;
        };
        Insert: {
          id?: string;
          business_id: string;
          day_of_week: number;
          is_closed?: boolean;
          open_time?: string | null;
          close_time?: string | null;
        };
        Update: {
          id?: string;
          business_id?: string;
          day_of_week?: number;
          is_closed?: boolean;
          open_time?: string | null;
          close_time?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "business_hours_business_id_fkey";
            columns: ["business_id"];
            isOneToOne: false;
            referencedRelation: "businesses";
            referencedColumns: ["id"];
          },
        ];
      };
      business_members: {
        Row: {
          id: string;
          business_id: string;
          user_id: string;
          role: MemberRole;
          display_name: string;
          job_title: string | null;
          counter_label: string | null;
          is_active: boolean;
          is_accepting_queue: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          business_id: string;
          user_id: string;
          role?: MemberRole;
          display_name: string;
          job_title?: string | null;
          counter_label?: string | null;
          is_active?: boolean;
          is_accepting_queue?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          business_id?: string;
          user_id?: string;
          role?: MemberRole;
          display_name?: string;
          job_title?: string | null;
          counter_label?: string | null;
          is_active?: boolean;
          is_accepting_queue?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "business_members_business_id_fkey";
            columns: ["business_id"];
            isOneToOne: false;
            referencedRelation: "businesses";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "business_members_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      business_secrets: {
        Row: {
          business_id: string;
          checkin_secret: string;
          rotated_at: string;
        };
        Insert: {
          business_id: string;
          checkin_secret?: string;
          rotated_at?: string;
        };
        Update: {
          business_id?: string;
          checkin_secret?: string;
          rotated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "business_secrets_business_id_fkey";
            columns: ["business_id"];
            isOneToOne: true;
            referencedRelation: "businesses";
            referencedColumns: ["id"];
          },
        ];
      };
      businesses: {
        Row: {
          id: string;
          owner_id: string;
          category_id: string | null;
          name: string;
          slug: string;
          description: string | null;
          phone: string | null;
          email: string | null;
          address_line1: string | null;
          city: string | null;
          state: string | null;
          postal_code: string | null;
          country: string | null;
          timezone: string;
          logo_url: string | null;
          cover_image_url: string | null;
          status: BusinessStatus;
          is_published: boolean;
          slot_interval_minutes: number;
          min_booking_notice_minutes: number;
          max_booking_advance_days: number;
          cancellation_cutoff_minutes: number;
          checkin_window_before_minutes: number;
          checkin_grace_after_minutes: number;
          walk_in_queue_enabled: boolean;
          prioritize_checked_in_appointments: boolean;
          max_daily_queue_size: number | null;
          require_account_for_booking: boolean;
          auto_confirm_bookings: boolean;
          notify_owner_new_booking: boolean;
          notify_owner_cancellation: boolean;
          notify_owner_pending_request: boolean;
          notify_owner_upcoming_reminder: boolean;
          send_customer_24h_reminder: boolean;
          send_customer_1h_reminder: boolean;
          approved_at: string | null;
          approved_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          owner_id: string;
          category_id?: string | null;
          name: string;
          slug: string;
          description?: string | null;
          phone?: string | null;
          email?: string | null;
          address_line1?: string | null;
          city?: string | null;
          state?: string | null;
          postal_code?: string | null;
          country?: string | null;
          timezone?: string;
          logo_url?: string | null;
          cover_image_url?: string | null;
          status?: BusinessStatus;
          is_published?: boolean;
          slot_interval_minutes?: number;
          min_booking_notice_minutes?: number;
          max_booking_advance_days?: number;
          cancellation_cutoff_minutes?: number;
          checkin_window_before_minutes?: number;
          checkin_grace_after_minutes?: number;
          walk_in_queue_enabled?: boolean;
          prioritize_checked_in_appointments?: boolean;
          max_daily_queue_size?: number | null;
          require_account_for_booking?: boolean;
          auto_confirm_bookings?: boolean;
          notify_owner_new_booking?: boolean;
          notify_owner_cancellation?: boolean;
          notify_owner_pending_request?: boolean;
          notify_owner_upcoming_reminder?: boolean;
          send_customer_24h_reminder?: boolean;
          send_customer_1h_reminder?: boolean;
          approved_at?: string | null;
          approved_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          owner_id?: string;
          category_id?: string | null;
          name?: string;
          slug?: string;
          description?: string | null;
          phone?: string | null;
          email?: string | null;
          address_line1?: string | null;
          city?: string | null;
          state?: string | null;
          postal_code?: string | null;
          country?: string | null;
          timezone?: string;
          logo_url?: string | null;
          cover_image_url?: string | null;
          status?: BusinessStatus;
          is_published?: boolean;
          slot_interval_minutes?: number;
          min_booking_notice_minutes?: number;
          max_booking_advance_days?: number;
          cancellation_cutoff_minutes?: number;
          checkin_window_before_minutes?: number;
          checkin_grace_after_minutes?: number;
          walk_in_queue_enabled?: boolean;
          prioritize_checked_in_appointments?: boolean;
          max_daily_queue_size?: number | null;
          require_account_for_booking?: boolean;
          auto_confirm_bookings?: boolean;
          notify_owner_new_booking?: boolean;
          notify_owner_cancellation?: boolean;
          notify_owner_pending_request?: boolean;
          notify_owner_upcoming_reminder?: boolean;
          send_customer_24h_reminder?: boolean;
          send_customer_1h_reminder?: boolean;
          approved_at?: string | null;
          approved_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "businesses_category_id_fkey";
            columns: ["category_id"];
            isOneToOne: false;
            referencedRelation: "categories";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "businesses_owner_id_fkey";
            columns: ["owner_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      categories: {
        Row: {
          id: string;
          slug: string;
          name: string;
          sort_order: number;
          is_active: boolean;
          created_at: string;
        };
        Insert: {
          id?: string;
          slug: string;
          name: string;
          sort_order?: number;
          is_active?: boolean;
          created_at?: string;
        };
        Update: {
          id?: string;
          slug?: string;
          name?: string;
          sort_order?: number;
          is_active?: boolean;
          created_at?: string;
        };
        Relationships: [];
      };
      notification_delivery_logs: {
        Row: {
          id: number;
          outbox_id: number;
          idempotency_key: string;
          template_name: string;
          recipient_email: string;
          provider: string;
          attempt_number: number;
          status: OutboxStatus;
          provider_message_id: string | null;
          http_status: number | null;
          error_message: string | null;
          created_at: string;
        };
        Insert: {
          id?: never;
          outbox_id: number;
          idempotency_key: string;
          template_name: string;
          recipient_email: string;
          provider: string;
          attempt_number: number;
          status: OutboxStatus;
          provider_message_id?: string | null;
          http_status?: number | null;
          error_message?: string | null;
          created_at?: string;
        };
        Update: {
          id?: never;
          outbox_id?: number;
          idempotency_key?: string;
          template_name?: string;
          recipient_email?: string;
          provider?: string;
          attempt_number?: number;
          status?: OutboxStatus;
          provider_message_id?: string | null;
          http_status?: number | null;
          error_message?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "notification_delivery_logs_outbox_id_fkey";
            columns: ["outbox_id"];
            isOneToOne: false;
            referencedRelation: "notification_outbox";
            referencedColumns: ["id"];
          },
        ];
      };
      notification_outbox: {
        Row: {
          id: number;
          idempotency_key: string;
          recipient_email: string;
          template_name: string;
          payload: Json;
          status: OutboxStatus;
          attempts: number;
          last_error: string | null;
          provider: string | null;
          provider_message_id: string | null;
          next_retry_at: string | null;
          scheduled_for: string;
          sent_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: never;
          idempotency_key: string;
          recipient_email: string;
          template_name: string;
          payload?: Json;
          status?: OutboxStatus;
          attempts?: number;
          last_error?: string | null;
          provider?: string | null;
          provider_message_id?: string | null;
          next_retry_at?: string | null;
          scheduled_for?: string;
          sent_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: never;
          idempotency_key?: string;
          recipient_email?: string;
          template_name?: string;
          payload?: Json;
          status?: OutboxStatus;
          attempts?: number;
          last_error?: string | null;
          provider?: string | null;
          provider_message_id?: string | null;
          next_retry_at?: string | null;
          scheduled_for?: string;
          sent_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      notifications: {
        Row: {
          id: number;
          user_id: string;
          business_id: string | null;
          type: string;
          title: string;
          body: string;
          action_url: string | null;
          is_read: boolean;
          read_at: string | null;
          created_at: string;
        };
        Insert: {
          id?: never;
          user_id: string;
          business_id?: string | null;
          type: string;
          title: string;
          body: string;
          action_url?: string | null;
          is_read?: boolean;
          read_at?: string | null;
          created_at?: string;
        };
        Update: {
          id?: never;
          user_id?: string;
          business_id?: string | null;
          type?: string;
          title?: string;
          body?: string;
          action_url?: string | null;
          is_read?: boolean;
          read_at?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "notifications_business_id_fkey";
            columns: ["business_id"];
            isOneToOne: false;
            referencedRelation: "businesses";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "notifications_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      profiles: {
        Row: {
          id: string;
          full_name: string;
          email: string;
          phone: string | null;
          avatar_url: string | null;
          preferred_timezone: string | null;
          email_reminders_enabled: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          full_name?: string;
          email: string;
          phone?: string | null;
          avatar_url?: string | null;
          preferred_timezone?: string | null;
          email_reminders_enabled?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          full_name?: string;
          email?: string;
          phone?: string | null;
          avatar_url?: string | null;
          preferred_timezone?: string | null;
          email_reminders_enabled?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      queue_sessions: {
        Row: {
          id: string;
          business_id: string;
          session_date: string;
          status: QueueSessionStatus;
          last_ticket_seq: number;
          opened_at: string;
          closed_at: string | null;
        };
        Insert: {
          id?: string;
          business_id: string;
          session_date: string;
          status?: QueueSessionStatus;
          last_ticket_seq?: number;
          opened_at?: string;
          closed_at?: string | null;
        };
        Update: {
          id?: string;
          business_id?: string;
          session_date?: string;
          status?: QueueSessionStatus;
          last_ticket_seq?: number;
          opened_at?: string;
          closed_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "queue_sessions_business_id_fkey";
            columns: ["business_id"];
            isOneToOne: false;
            referencedRelation: "businesses";
            referencedColumns: ["id"];
          },
        ];
      };
      queue_tickets: {
        Row: {
          id: string;
          business_id: string;
          session_id: string;
          service_id: string;
          appointment_id: string | null;
          customer_id: string | null;
          assigned_staff_id: string | null;
          customer_name: string;
          customer_email: string | null;
          customer_phone: string | null;
          ticket_seq: number;
          ticket_number: string;
          public_token: string;
          source: QueueSource;
          priority_score: number;
          status: QueueTicketStatus;
          estimated_duration_minutes: number;
          joined_at: string;
          called_at: string | null;
          serving_started_at: string | null;
          completed_at: string | null;
          cancelled_at: string | null;
          notes: string | null;
        };
        Insert: {
          id?: string;
          business_id: string;
          session_id: string;
          service_id: string;
          appointment_id?: string | null;
          customer_id?: string | null;
          assigned_staff_id?: string | null;
          customer_name: string;
          customer_email?: string | null;
          customer_phone?: string | null;
          ticket_seq: number;
          ticket_number: string;
          public_token?: string;
          source: QueueSource;
          priority_score?: number;
          status?: QueueTicketStatus;
          estimated_duration_minutes: number;
          joined_at?: string;
          called_at?: string | null;
          serving_started_at?: string | null;
          completed_at?: string | null;
          cancelled_at?: string | null;
          notes?: string | null;
        };
        Update: {
          id?: string;
          business_id?: string;
          session_id?: string;
          service_id?: string;
          appointment_id?: string | null;
          customer_id?: string | null;
          assigned_staff_id?: string | null;
          customer_name?: string;
          customer_email?: string | null;
          customer_phone?: string | null;
          ticket_seq?: number;
          ticket_number?: string;
          public_token?: string;
          source?: QueueSource;
          priority_score?: number;
          status?: QueueTicketStatus;
          estimated_duration_minutes?: number;
          joined_at?: string;
          called_at?: string | null;
          serving_started_at?: string | null;
          completed_at?: string | null;
          cancelled_at?: string | null;
          notes?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "queue_tickets_appointment_id_fkey";
            columns: ["appointment_id"];
            isOneToOne: true;
            referencedRelation: "appointments";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "queue_tickets_business_id_assigned_staff_id_fkey";
            columns: ["business_id", "assigned_staff_id"];
            isOneToOne: false;
            referencedRelation: "business_members";
            referencedColumns: ["business_id", "id"];
          },
          {
            foreignKeyName: "queue_tickets_business_id_service_id_fkey";
            columns: ["business_id", "service_id"];
            isOneToOne: false;
            referencedRelation: "services";
            referencedColumns: ["business_id", "id"];
          },
          {
            foreignKeyName: "queue_tickets_business_id_session_id_fkey";
            columns: ["business_id", "session_id"];
            isOneToOne: false;
            referencedRelation: "queue_sessions";
            referencedColumns: ["business_id", "id"];
          },
        ];
      };
      services: {
        Row: {
          id: string;
          business_id: string;
          name: string;
          description: string | null;
          duration_minutes: number;
          buffer_before_minutes: number;
          buffer_after_minutes: number;
          price: number;
          currency: string;
          mode: ServiceMode;
          queue_prefix: string;
          sort_order: number;
          is_active: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          business_id: string;
          name: string;
          description?: string | null;
          duration_minutes: number;
          buffer_before_minutes?: number;
          buffer_after_minutes?: number;
          price?: number;
          currency?: string;
          mode?: ServiceMode;
          queue_prefix?: string;
          sort_order?: number;
          is_active?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          business_id?: string;
          name?: string;
          description?: string | null;
          duration_minutes?: number;
          buffer_before_minutes?: number;
          buffer_after_minutes?: number;
          price?: number;
          currency?: string;
          mode?: ServiceMode;
          queue_prefix?: string;
          sort_order?: number;
          is_active?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "services_business_id_fkey";
            columns: ["business_id"];
            isOneToOne: false;
            referencedRelation: "businesses";
            referencedColumns: ["id"];
          },
        ];
      };
      staff_invites: {
        Row: {
          id: string;
          business_id: string;
          invited_by: string;
          email: string;
          role: MemberRole;
          token_hash: string;
          status: InviteStatus;
          expires_at: string;
          accepted_by: string | null;
          accepted_at: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          business_id: string;
          invited_by: string;
          email: string;
          role?: MemberRole;
          token_hash: string;
          status?: InviteStatus;
          expires_at: string;
          accepted_by?: string | null;
          accepted_at?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          business_id?: string;
          invited_by?: string;
          email?: string;
          role?: MemberRole;
          token_hash?: string;
          status?: InviteStatus;
          expires_at?: string;
          accepted_by?: string | null;
          accepted_at?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "staff_invites_business_id_fkey";
            columns: ["business_id"];
            isOneToOne: false;
            referencedRelation: "businesses";
            referencedColumns: ["id"];
          },
        ];
      };
      staff_schedules: {
        Row: {
          id: string;
          business_id: string;
          staff_id: string;
          day_of_week: number;
          start_time: string;
          end_time: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          business_id: string;
          staff_id: string;
          day_of_week: number;
          start_time: string;
          end_time: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          business_id?: string;
          staff_id?: string;
          day_of_week?: number;
          start_time?: string;
          end_time?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "staff_schedules_business_id_staff_id_fkey";
            columns: ["business_id", "staff_id"];
            isOneToOne: false;
            referencedRelation: "business_members";
            referencedColumns: ["business_id", "id"];
          },
        ];
      };
      staff_services: {
        Row: {
          business_id: string;
          staff_id: string;
          service_id: string;
        };
        Insert: {
          business_id: string;
          staff_id: string;
          service_id: string;
        };
        Update: {
          business_id?: string;
          staff_id?: string;
          service_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "staff_services_business_id_staff_id_fkey";
            columns: ["business_id", "staff_id"];
            isOneToOne: false;
            referencedRelation: "business_members";
            referencedColumns: ["business_id", "id"];
          },
          {
            foreignKeyName: "staff_services_business_id_service_id_fkey";
            columns: ["business_id", "service_id"];
            isOneToOne: false;
            referencedRelation: "services";
            referencedColumns: ["business_id", "id"];
          },
        ];
      };
      staff_time_off: {
        Row: {
          id: string;
          business_id: string;
          staff_id: string;
          start_at: string;
          end_at: string;
          reason: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          business_id: string;
          staff_id: string;
          start_at: string;
          end_at: string;
          reason?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          business_id?: string;
          staff_id?: string;
          start_at?: string;
          end_at?: string;
          reason?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "staff_time_off_business_id_staff_id_fkey";
            columns: ["business_id", "staff_id"];
            isOneToOne: false;
            referencedRelation: "business_members";
            referencedColumns: ["business_id", "id"];
          },
        ];
      };
    };
    Views: {
      public_businesses: {
        Row: {
          id: string;
          category_id: string | null;
          name: string;
          slug: string;
          description: string | null;
          phone: string | null;
          email: string | null;
          address_line1: string | null;
          city: string | null;
          state: string | null;
          postal_code: string | null;
          country: string | null;
          timezone: string;
          logo_url: string | null;
          slot_interval_minutes: number;
          min_booking_notice_minutes: number;
          max_booking_advance_days: number;
          cancellation_cutoff_minutes: number;
          checkin_window_before_minutes: number;
          checkin_grace_after_minutes: number;
          walk_in_queue_enabled: boolean;
          prioritize_checked_in_appointments: boolean;
          require_account_for_booking: boolean;
          cover_image_url: string | null;
          auto_confirm_bookings: boolean;
        };
        Relationships: [];
      };
      public_business_staff: {
        Row: {
          id: string;
          business_id: string;
          display_name: string;
          job_title: string | null;
          counter_label: string | null;
          is_accepting_queue: boolean;
        };
        Relationships: [];
      };
    };
    Functions: {
      advance_queue_ticket: {
        Args: {
          p_business_id: string;
          p_staff_id: string;
          p_service_id?: string | null;
        };
        Returns: Database["public"]["Tables"]["queue_tickets"]["Row"] | null;
      };
      analytics_business_summary: {
        Args: {
          p_business_id: string;
          p_start_date: string;
          p_end_date: string;
          p_service_id?: string | null;
        };
        Returns: Json;
      };
      book_appointment: {
        Args: {
          p_business_id: string;
          p_service_id: string;
          p_staff_id: string | null;
          p_customer_id: string | null;
          p_customer_name: string;
          p_customer_email: string;
          p_customer_phone: string | null;
          p_start_at: string;
          p_notes?: string | null;
        };
        Returns: Database["public"]["Tables"]["appointments"]["Row"];
      };
      check_rate_limit: {
        Args: {
          p_bucket_key: string;
          p_max_hits: number;
          p_window_seconds: number;
        };
        Returns: {
          allowed: boolean;
          remaining: number;
          retry_after_seconds: number;
          reset_at: string;
        }[];
      };
      claim_notification_outbox: {
        Args: {
          p_limit?: number;
          p_max_attempts?: number;
        };
        Returns: Database["public"]["Tables"]["notification_outbox"]["Row"][];
      };
      cleanup_expired_rate_limits: {
        Args: {
          p_limit?: number;
        };
        Returns: number;
      };
      issue_queue_ticket: {
        Args: {
          p_business_id: string;
          p_service_id: string;
          p_customer_id: string | null;
          p_customer_name: string;
          p_customer_email: string | null;
          p_customer_phone: string | null;
          p_source: QueueSource;
          p_appointment_id?: string | null;
          p_notes?: string | null;
        };
        Returns: Database["public"]["Tables"]["queue_tickets"]["Row"];
      };
      reschedule_appointment: {
        Args: {
          p_appointment_id: string;
          p_new_start_at: string;
          p_new_staff_id?: string | null;
        };
        Returns: Database["public"]["Tables"]["appointments"]["Row"];
      };
    };
    Enums: {
      appointment_status: AppointmentStatus;
      business_status: BusinessStatus;
      invite_status: InviteStatus;
      member_role: MemberRole;
      notification_channel: NotificationChannel;
      outbox_status: OutboxStatus;
      queue_session_status: QueueSessionStatus;
      queue_source: QueueSource;
      queue_ticket_status: QueueTicketStatus;
      service_mode: ServiceMode;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

export type Tables<T extends keyof Database["public"]["Tables"]> =
  Database["public"]["Tables"][T]["Row"];
export type TablesInsert<T extends keyof Database["public"]["Tables"]> =
  Database["public"]["Tables"][T]["Insert"];
export type TablesUpdate<T extends keyof Database["public"]["Tables"]> =
  Database["public"]["Tables"][T]["Update"];
export type Views<T extends keyof Database["public"]["Views"]> =
  Database["public"]["Views"][T]["Row"];
export type Enums<T extends keyof Database["public"]["Enums"]> =
  Database["public"]["Enums"][T];

export type UserProfile = Tables<"profiles">;
export type BusinessSummary = Views<"public_businesses">;
export type ServiceItem = Tables<"services">;
export type BusinessMember = Tables<"business_members">;
