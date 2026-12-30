import type { Category } from '../../types'

/**
 * Demo Clothing Catalog types.
 *
 * The catalog is a LOCAL, read-only demo dataset built by
 * scripts/build_demo_catalog.py into public/demo-catalog/ (git-ignored).
 * It is never written to the Supabase `clothing_items` table, so it cannot
 * mix with a user's private wardrobe or bypass wardrobe RLS.
 */

export type SleeveLength = 'short_sleeve' | 'long_sleeve' | 'sleeveless'
export type ReviewStatus = 'pending' | 'approved' | 'rejected'
/** Who a garment is cut for. Unisex garments are offered on both mannequins. */
export type GarmentGender = 'unisex' | 'female' | 'male'

export type CatalogSourceGroup =
  | 'edited_clothing'
  | 'team_photos_part_1'
  | 'team_photos_part_2'
  | 'catalog_references'
  | 'fashion_catalog'
  | 'retail_catalog'

/** Extra classification from the English image review (fitsync-catalog/2), on imported items only. */
export interface CatalogItemDetails {
  garment_type: string
  item_kind: 'single_item' | 'set' | 'draped_garment' | 'uncertain'
  occasions: { code: string; condition: string | null }[]
  themes: string[]
  visual_evidence: string[]
  review_status: 'classified' | 'needs_review' | 'no_item'
  review_note: string | null
}

export interface CatalogItemRaw {
  id: string
  image: string
  thumb: string
  width: number
  height: number
  bytes: number
  thumb_width: number
  thumb_height: number
  source_group: CatalogSourceGroup
  role: string
  origin: { label: string; detail: string }
  source_path: string
  original_sha256: string
  /** Suggested English display name (imported items). */
  display_name?: string
  details?: CatalogItemDetails
  suggested: {
    category: Category | null
    sleeve_length: SleeveLength | null
    gender?: GarmentGender | null
    note: string | null
    by: string
  }
  review: {
    status: ReviewStatus
    category: Category | null
    name: string | null
    rights_confirmed: boolean
    /** Team-confirmed sleeve length (scripts/demo_catalog_selection.json) */
    sleeve_length?: SleeveLength | null
    /** Team-confirmed gender (scripts/demo_catalog_selection.json) */
    gender?: GarmentGender | null
    /** Confirmed "#rrggbb", used instead of reading the photo (scripts/demo_catalog_colors.json) */
    color?: string | null
  }
  flags: string[]
}

export interface CatalogFile {
  schema: string
  generated_at: string
  source_manifest: {
    dataset: string | null
    version: string | null
    notes: string | null
    item_count: number
  }
  policy: { production_import: string; storage: string }
  items: CatalogItemRaw[]
  excluded: { id: string; source_path: string; reason: string }[]
}

/** A reviewer's decision, kept in this browser only until it is exported and approved. */
export interface LocalReview {
  status: ReviewStatus
  category: Category | null
  name: string
  sleeve_length: SleeveLength | null
  rights_confirmed: boolean
  /** Absent in reviews saved before gender existed. */
  gender?: GarmentGender | null
  reviewed_at: string
}

/** Catalog item merged with any local review: what the UI actually shows. */
export interface CatalogItem extends CatalogItemRaw {
  imageUrl: string
  thumbUrl: string
  local: LocalReview | null
  category: Category | null
  categoryConfirmed: boolean
  displayName: string
  /** False when displayName is a fallback built from the category, not a name someone gave it. */
  named: boolean
  sleeveLength: SleeveLength | null
  status: ReviewStatus
  rightsConfirmed: boolean
  /** 'unisex' until someone sets it. */
  gender: GarmentGender
  genderConfirmed: boolean
}

/** Extra info the AI Try-On panel needs about a demo garment. */
export interface DemoGarmentMeta {
  catalogId: string
  originLabel: string
  categoryConfirmed: boolean
  rightsConfirmed: boolean
  sleeveLength: SleeveLength | null
}
