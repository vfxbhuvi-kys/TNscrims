export type UserRole = 'player' | 'host' | 'admin' | 'owner';
export type GameName = 'PUBG Mobile' | 'Free Fire';
export type EventType = 'scrim' | 'tournament';
export type TournamentStatus = 'open' | 'full' | 'closed' | 'cancelled';
export type PageName = 'home' | 'mybookings' | 'host' | 'admin' | 'owner';
export type GameFilter = 'All' | GameName;

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  hostName: string;
  hostLogoPath: string;
  hostAbout: string;
}

export interface Tournament {
  id: string;
  title: string;
  eventType: EventType;
  game: GameName;
  mode: string;
  map: string;
  entryFee: number;
  prizePool: number;
  maxTeams: number;
  bookedTeams: number;
  playersPerTeam: number;
  startAt: string;
  rules: string;
  hostId: string;
  hostName: string;
  hostLogoPath: string;
  hostAbout: string;
  eventPosterPath: string;
  invitedSlotsPosterPath: string;
  rulesPosterPath: string;
  status: TournamentStatus;
  createdAt: string;
}

export interface Booking {
  id: string;
  tournamentId: string;
  tournamentTitle: string;
  hostId: string;
  playerId: string;
  playerEmail: string;
  teamName: string;
  gameId: string;
  status: 'confirmed';
  paymentStatus: 'unpaid' | 'paid';
  entryFee: number;
  slotNumber: number;
  createdAt: string;
}

export interface EventSlot {
  slot_number: number;
  is_booked: boolean;
  booker_name: string | null;
  team_name: string | null;
}

export interface HostApplication {
  id: string;
  uid: string;
  email: string;
  hostName: string;
  phone: string;
  about: string;
  youtubeUrl: string;
  instagramUrl: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  reviewedAt: string | null;
}

export interface HostPublicProfile {
  hostId: string;
  youtubeUrl: string;
  instagramUrl: string;
}

type NoWrite = { [key: string]: never };

type ProfileRow = {
  id: string;
  email: string;
  display_name: string;
  role: UserRole;
  host_name: string | null;
  host_logo_path: string;
  host_about: string;
  created_at: string;
  updated_at: string;
};

type HostApplicationRow = {
  id: string;
  user_id: string;
  email: string;
  host_name: string;
  phone: string;
  about: string;
  youtube_url: string;
  instagram_url: string;
  status: 'pending' | 'approved' | 'rejected';
  created_at: string;
  reviewed_at: string | null;
};

type HostPublicProfileRow = {
  host_id: string;
  host_name: string;
  host_logo_path: string;
  host_about: string;
  youtube_url: string;
  instagram_url: string;
};

type HostRatingRow = {
  host_id: string;
  player_id: string;
  rating: number;
  created_at: string;
};

type HostRatingSummaryRow = {
  host_id: string;
  average_rating: number;
  rating_count: number;
};

type HostRatingStatusRow = {
  has_rated: boolean;
  can_rate: boolean;
};

type TournamentRow = {
  id: string;
  title: string;
  event_type: EventType;
  game: GameName;
  mode: string;
  map: string;
  entry_fee: number;
  prize_pool: number;
  max_teams: number;
  booked_teams: number;
  players_per_team: number;
  start_at: string;
  rules: string;
  host_id: string;
  host_name: string;
  host_logo_path: string;
  host_about: string;
  event_poster_path: string;
  invited_slots_poster_path: string;
  rules_poster_path: string;
  status: TournamentStatus;
  created_at: string;
};

type BookingRow = {
  id: string;
  tournament_id: string;
  tournament_title: string;
  host_id: string;
  player_id: string;
  player_email: string;
  team_name: string;
  game_id: string;
  status: 'confirmed';
  payment_status: 'unpaid' | 'paid';
  phone_number: string;
  payment_proof_path: string;
  payment_proof_submitted_at: string | null;
  entry_fee: number;
  slot_number: number;
  booker_name: string;
  created_at: string;
};

type TournamentOperationsRow = {
  tournament_id: string;
  payment_url: string;
  payment_instructions: string;
  payment_qr_path: string;
  updated_by: string | null;
  updated_at: string;
};

type TournamentRoomDetailsRow = {
  tournament_id: string;
  room_id: string;
  room_password: string;
  updated_by: string | null;
  updated_at: string;
};

export interface Database {
  public: {
    Tables: {
      profiles: {
        Row: ProfileRow;
        Insert: NoWrite;
        Update: { display_name?: string; updated_at?: string };
        Relationships: [];
      };
      host_applications: {
        Row: HostApplicationRow;
        Insert: Omit<HostApplicationRow, 'id' | 'created_at' | 'reviewed_at'> & {
          id?: string;
          created_at?: string;
          reviewed_at?: string | null;
        };
        Update: never;
        Relationships: [];
      };
      host_public_profiles: {
        Row: HostPublicProfileRow;
        Insert: Pick<HostPublicProfileRow, 'host_id'> & Partial<Omit<HostPublicProfileRow, 'host_id'>>;
        Update: Partial<Omit<HostPublicProfileRow, 'host_id'>>;
        Relationships: [];
      };
      host_ratings: {
        Row: HostRatingRow;
        Insert: NoWrite;
        Update: NoWrite;
        Relationships: [];
      };
      tournaments: {
        Row: TournamentRow;
        Insert: NoWrite;
        Update: NoWrite;
        Relationships: [];
      };
      bookings: {
        Row: BookingRow;
        Insert: NoWrite;
        Update: NoWrite;
        Relationships: [];
      };
      tournament_operations: {
        Row: TournamentOperationsRow;
        Insert: NoWrite;
        Update: NoWrite;
        Relationships: [];
      };
      tournament_room_details: {
        Row: TournamentRoomDetailsRow;
        Insert: NoWrite;
        Update: NoWrite;
        Relationships: [];
      };
    };
    Views: {
      host_rating_summaries: {
        Row: HostRatingSummaryRow;
        Relationships: [];
      };
    };
    Functions: {
      create_booking: {
        Args: { p_tournament_id: string; p_team_name: string; p_game_id: string };
        Returns: string;
      };
      book_tournament_slot: {
        Args: {
          p_tournament_id: string;
          p_slot_number: number;
          p_team_name: string;
          p_game_id: string;
          p_phone_number?: string;
          p_payment_proof_path?: string;
        };
        Returns: string;
      };
      create_event: {
        Args: {
          p_event_type: EventType;
          p_title: string;
          p_game: GameName;
          p_mode: string;
          p_map: string;
          p_entry_fee: number;
          p_prize_pool: number;
          p_max_teams: number;
          p_players_per_team: number;
          p_start_at: string;
          p_rules: string;
          p_event_poster_path: string;
          p_invited_slots_poster_path: string;
          p_rules_poster_path: string;
        };
        Returns: string;
      };
      create_tournament: {
        Args: {
          p_title: string;
          p_game: GameName;
          p_mode: string;
          p_map: string;
          p_entry_fee: number;
          p_prize_pool: number;
          p_max_teams: number;
          p_players_per_team: number;
          p_start_at: string;
          p_rules: string;
        };
        Returns: string;
      };
      review_host_application: {
        Args: { p_application_id: string; p_status: 'approved' | 'rejected' };
        Returns: undefined;
      };
      set_admin_access: {
        Args: { p_target_user_id: string; p_enabled: boolean };
        Returns: undefined;
      };
      set_tournament_operations: {
        Args: {
          p_tournament_id: string;
          p_payment_instructions: string;
          p_payment_qr_path: string;
          p_room_id: string;
          p_room_password: string;
        };
        Returns: undefined;
      };
      set_booking_payment_status: {
        Args: { p_booking_id: string; p_payment_status: 'paid' | 'unpaid' };
        Returns: undefined;
      };
      submit_booking_payment_proof: {
        Args: { p_booking_id: string; p_phone_number: string; p_payment_proof_path: string };
        Returns: undefined;
      };
      set_tournament_status: {
        Args: { p_tournament_id: string; p_status: 'open' | 'closed' | 'cancelled' };
        Returns: undefined;
      };
      set_host_profile: {
        Args: { p_host_about: string; p_host_logo_path: string };
        Returns: undefined;
      };
      get_host_rating_status: {
        Args: { p_host_id: string };
        Returns: HostRatingStatusRow[];
      };
      submit_host_rating: {
        Args: { p_host_id: string; p_rating: number };
        Returns: undefined;
      };
      get_event_slots: {
        Args: { p_tournament_id: string };
        Returns: EventSlot[];
      };
    };
    Enums: {
      user_role: UserRole;
      event_type: EventType;
      tournament_status: TournamentStatus;
      host_application_status: 'pending' | 'approved' | 'rejected';
    };
    CompositeTypes: { [_ in never]: never };
  };
}
