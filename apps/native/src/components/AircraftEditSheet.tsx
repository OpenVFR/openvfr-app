/**
 * AircraftEditSheet — create/edit an aircraft profile on-device.
 *
 * Native parity with web's AircraftLibrary.tsx form. POH import here goes
 * through the pilot's own AI assistant (share the prompt, paste the answer
 * back); the server-side PDF extraction stays web-only. Saves via
 * useAircraftSync's pushAircraft (local AsyncStorage + best-effort cloud
 * upsert).
 */

import { parseDecimal } from '@open-vfr/shared/parseDecimal'
import React, { useEffect, useState } from 'react'
import {
  View, Text, TouchableOpacity, StyleSheet, TextInput, ScrollView, Share,
} from 'react-native'
import { buildPohPrompt, parsePohReply, PohReplyError, POH_FIELDS, POH_MODEL_ADVICE, type PohField } from '@open-vfr/shared/pohImport'
import { ASSISTANT_STEPS } from '@open-vfr/shared/assistantHelp'
import { useAssistantMcpUrl } from '../hooks/useAssistantMcpUrl'
import { FUEL_CODES, FUEL_LABELS, normalizeFuelCodes, preferenceLabel } from '@open-vfr/shared/fuelTypes'
import type { FuelCode, TransponderMode, AdsbCode, WakeCategory } from '@open-vfr/shared/types'
import { EQUIPMENT_LETTERS, STANDARD_EQUIPMENT_NOTE, WAKE_LABELS, ADSB_LABELS, fplAircraftItems, isIcaoType, normaliseEquipment, normaliseIcaoType, vhfFromEquipment } from '@open-vfr/shared/icaoFlightPlan'
import { AppIcon } from './AppIcon'
import * as Crypto from 'expo-crypto'
import type { AircraftProfileDocType, AircraftCategory } from '../types/db'
import { NativeSheet } from './NativeSheet'
import { theme, useScaledTheme, useThemedStyles, type ScaledTheme } from '../styles/theme'

const CATEGORIES: { value: AircraftCategory; label: string }[] = [
  { value: 'SEP',    label: 'Single-engine' },
  { value: 'MEP',    label: 'Multi-engine' },
  { value: 'MICRO',  label: 'Microlight' },
  { value: 'GYRO',   label: 'Gyroplane' },
  { value: 'HELI',   label: 'Helicopter' },
  { value: 'TMG',    label: 'Motor glider' },
  { value: 'GLIDER', label: 'Glider' },
]

const HAS_FUEL   = (c: AircraftCategory) => c !== 'GLIDER'
const HAS_ENGINE = (c: AircraftCategory) => c !== 'GLIDER'
/** Typical glide when the pilot picks a category that glides well (nothing is assumed for the others: 0 = not set). */
const TYPICAL_GLIDE: Partial<Record<AircraftCategory, { bestGlideIas: string; glideRatio: string }>> = {
  GLIDER: { bestGlideIas: '65', glideRatio: '30' },
  TMG:    { bestGlideIas: '60', glideRatio: '20' },
}

type FormState = {
  name: string; registration: string; icaoType: string; category: AircraftCategory
  cruiseAltFt: string; cruiseIas: string
  fuelBurnLhr: string; maxFuelL: string; taxiFuelL: string; landingFuelL: string
  holdingMin: string; contingencyPct: string; diversionMin: string
  serviceCeilingFt: string; rocSlFpm: string; rocCeilingFpm: string
  climbIas: string; climbFuelLhr: string
  descentFpm: string; descentIas: string; descentFuelLhr: string
  bestGlideIas: string; glideRatio: string
  takeoffSpeedKts: string
  maxCrosswindKts: string
  climbFuelCeilingLhr: string
  unusableFuelL: string
  finalReserveMin: string
  takeoffDist50ftM: string
  landingDist50ftM: string
  vs0Kts: string
  vs1Kts: string
  vxKts: string
  vfeKts: string
  vaKts: string
  vnoKts: string
  vneKts: string
  minRunwayM: string
  hardRunwayOnly: boolean
  fuelTypes: FuelCode[]
  transponder: '' | TransponderMode
  // ICAO flight plan items
  wakeCategory: '' | WakeCategory
  equipmentMode: 'unset' | 'S' | 'N' | 'custom'
  equipmentLetters: string[]
  adsb: '' | AdsbCode
  colour: string
  modeSHex: string
}

const EMPTY: FormState = {
  name: '', registration: '', icaoType: '', category: 'SEP',
  cruiseAltFt: '5000', cruiseIas: '100',
  fuelBurnLhr: '25', maxFuelL: '150', taxiFuelL: '5', landingFuelL: '20',
  holdingMin: '30', contingencyPct: '10', diversionMin: '30',
  serviceCeilingFt: '14000', rocSlFpm: '700', rocCeilingFpm: '100',
  climbIas: '80', climbFuelLhr: '30',
  descentFpm: '500', descentIas: '100', descentFuelLhr: '15',
  bestGlideIas: '0', glideRatio: '0',
  takeoffSpeedKts: '0',
  maxCrosswindKts: '0',
  climbFuelCeilingLhr: '0',
  unusableFuelL: '0',
  finalReserveMin: '0',
  takeoffDist50ftM: '0',
  landingDist50ftM: '0',
  vs0Kts: '0',
  vs1Kts: '0',
  vxKts: '0',
  vfeKts: '0',
  vaKts: '0',
  vnoKts: '0',
  vneKts: '0',
  minRunwayM: '0',
  hardRunwayOnly: false,
  fuelTypes: [],
  transponder: '',
  wakeCategory: '', equipmentMode: 'unset', equipmentLetters: [], adsb: '', colour: '', modeSHex: '',
}

function toForm(p: AircraftProfileDocType): FormState {
  return {
    name: p.name, registration: p.registration, icaoType: p.icaoType, category: p.category ?? 'SEP',
    cruiseAltFt: String(p.cruiseAltFt), cruiseIas: String(p.cruiseIas),
    fuelBurnLhr: String(p.fuelBurnLhr), maxFuelL: String(p.maxFuelL),
    taxiFuelL: String(p.taxiFuelL), landingFuelL: String(p.landingFuelL),
    holdingMin: String(p.holdingMin), contingencyPct: String(p.contingencyPct),
    diversionMin: String(p.diversionMin || 30),
    serviceCeilingFt: String(p.serviceCeilingFt ?? 0), rocSlFpm: String(p.rocSlFpm ?? 0),
    rocCeilingFpm: String(p.rocCeilingFpm ?? 0), climbIas: String(p.climbIas ?? 0),
    climbFuelLhr: String(p.climbFuelLhr ?? 0), descentFpm: String(p.descentFpm ?? 0),
    descentIas: String(p.descentIas ?? 0), descentFuelLhr: String(p.descentFuelLhr ?? 0),
    bestGlideIas: String(p.bestGlideIas ?? 0), glideRatio: String(p.glideRatio ?? 0),
    takeoffSpeedKts: String(p.takeoffSpeedKts ?? 0),
    maxCrosswindKts: String(p.maxCrosswindKts ?? 0),
    climbFuelCeilingLhr: String(p.climbFuelCeilingLhr ?? 0),
    unusableFuelL: String(p.unusableFuelL ?? 0),
    finalReserveMin: String(p.finalReserveMin ?? 0),
    takeoffDist50ftM: String(p.takeoffDist50ftM ?? 0),
    landingDist50ftM: String(p.landingDist50ftM ?? 0),
    vs0Kts: String(p.vs0Kts ?? 0),
    vs1Kts: String(p.vs1Kts ?? 0),
    vxKts: String(p.vxKts ?? 0),
    vfeKts: String(p.vfeKts ?? 0),
    vaKts: String(p.vaKts ?? 0),
    vnoKts: String(p.vnoKts ?? 0),
    vneKts: String(p.vneKts ?? 0),
    minRunwayM: String(p.minRunwayM ?? 0),
    hardRunwayOnly: p.hardRunwayOnly === true,
    fuelTypes: normalizeFuelCodes(p.fuelTypes),
    transponder: p.transponder ?? '',
    wakeCategory: p.wakeCategory ?? '',
    equipmentMode: equipmentModeOf(p),
    equipmentLetters: equipmentModeOf(p) === 'custom' ? (normaliseEquipment(p.equipment).length ? [...normaliseEquipment(p.equipment)] : ['V']) : [],
    adsb: p.adsb ?? '',
    colour: p.colour ?? '',
    modeSHex: p.modeSHex ?? '',
  }
}

/** A profile that only has the older radio flag opens as VHF (V) or none (N). */
function equipmentModeOf(p: { equipment?: readonly string[]; hasRadio?: boolean }): FormState['equipmentMode'] {
  const l = normaliseEquipment(p.equipment)
  if (l.length === 0) return p.hasRadio === true ? 'custom' : p.hasRadio === false ? 'N' : 'unset'
  return l[0] === 'S' ? 'S' : l[0] === 'N' ? 'N' : 'custom'
}

/** The equipment letters the form stands for (undefined = not set). */
function equipmentOf(f: Pick<FormState, 'equipmentMode' | 'equipmentLetters'>): string[] | undefined {
  if (f.equipmentMode === 'S') return ['S']
  if (f.equipmentMode === 'N') return ['N']
  if (f.equipmentMode === 'custom') { const l = normaliseEquipment(f.equipmentLetters); return l.length ? l : undefined }
  return undefined
}

function num(s: string, fallback = 0): number {
  const n = parseDecimal(s)
  return isNaN(n) ? fallback : n
}

interface Props {
  /** null = create new; an existing profile = edit */
  profile: AircraftProfileDocType | null
  visible: boolean
  onClose: () => void
  onSave:  (doc: AircraftProfileDocType) => void
}

const FIELD_LABELS: Record<string, string> = {
  name: 'Name', registration: 'Registration', cruiseAltFt: 'Cruise Alt', cruiseIas: 'Cruise IAS',
  fuelBurnLhr: 'Fuel burn', maxFuelL: 'Max fuel',
}

export function AircraftEditSheet({ profile, visible, onClose, onSave }: Props) {
  const styles = useThemedStyles(makeStyles)
  const [form, setForm]     = useState<FormState>(EMPTY)
  const [errors, setErrors] = useState<Record<string, string>>({})
  // POH import through the pilot's AI assistant.
  // Which way is open: paste an assistant's answer, connect the assistant, or none.
  const [pohMethod, setPohMethod]   = useState<'paste' | 'connect' | null>(null)
  // The connection is offered only where the server offers it to this account.
  const mcpUrl = useAssistantMcpUrl(true)
  const [pohReply, setPohReply]     = useState('')
  const [pohError, setPohError]     = useState('')
  const [pohDone, setPohDone]       = useState(false)
  // Per field: why the imported value needs checking (not found, looks wrong).
  const [pohNotes, setPohNotes]     = useState<Partial<Record<keyof FormState, string>>>({})

  useEffect(() => {
    if (visible) {
      setForm(profile ? toForm(profile) : EMPTY); setErrors({})
      setPohMethod(null); setPohReply(''); setPohError(''); setPohDone(false); setPohNotes({})
    }
  }, [visible, profile])

  function set<K extends keyof FormState>(key: K, val: FormState[K]) {
    setForm(f => ({ ...f, [key]: val }))
    setErrors(e => { if (!e[key]) return e; const n = { ...e }; delete n[key]; return n })
    setPohNotes(m => { if (!m[key]) return m; const n = { ...m }; delete n[key]; return n })
  }

  function sharePohPrompt() {
    // The share sheet lists the installed assistant apps; copying is also offered there.
    void Share.share({ message: buildPohPrompt() })
  }

  /** Put what the POH import found into the form, and mark what was not found or needs checking. */
  function applyPohValues(r: { values: Partial<Record<PohField, string>>; pages: Partial<Record<PohField, string>>; warnings: Partial<Record<PohField, string>>; fuelTypes: FuelCode[]; category: AircraftCategory | null }) {
    const notes: Partial<Record<keyof FormState, string>> = {}
    const patch: Partial<FormState> = {}
    for (const key of POH_FIELDS) {
      const v = r.values[key]
      const page = r.pages[key] ? ` (POH page ${r.pages[key]})` : ''
      if (v === undefined) notes[key] = 'Not found in POH, verify'
      else {
        patch[key] = v
        if (r.warnings[key]) notes[key] = `${r.warnings[key]}${page}, check against the POH`
      }
    }
    if (r.fuelTypes.length > 0) patch.fuelTypes = r.fuelTypes
    if (r.category) patch.category = r.category
    setForm(f => ({ ...f, ...patch }))
    setPohNotes(notes)
    setPohError(''); setPohReply(''); setPohMethod(null); setPohDone(true)
  }

  function applyPohReply() {
    try {
      applyPohValues(parsePohReply(pohReply))
    } catch (err) {
      setPohError(err instanceof PohReplyError ? err.message : 'Could not read the answer.')
    }
  }

  function validate(): boolean {
    const e: Record<string, string> = {}
    if (!form.name.trim())         e.name = 'Required'
    if (!form.registration.trim()) e.registration = 'Required'
    if (num(form.cruiseAltFt) <= 0) e.cruiseAltFt = 'Must be > 0'
    if (num(form.cruiseIas)   <= 0) e.cruiseIas   = 'Must be > 0'
    if (HAS_FUEL(form.category)) {
      if (num(form.fuelBurnLhr) <= 0) e.fuelBurnLhr = 'Must be > 0'
      if (num(form.maxFuelL)    <= 0) e.maxFuelL    = 'Must be > 0'
    }
    setErrors(e)
    return Object.keys(e).length === 0
  }

  function handleSave() {
    if (!validate()) return
    const cat = form.category
    const doc: AircraftProfileDocType = {
      // Keep fields this sheet does not edit; saving here is the pilot's review,
      // so an assistant's "check before use" mark goes.
      ...profile,
      assistantReview: undefined,
      id:               profile?.id ?? Crypto.randomUUID(),
      name:             form.name.trim(),
      registration:     form.registration.trim().toUpperCase(),
      icaoType:         normaliseIcaoType(form.icaoType),
      category:         cat,
      cruiseAltFt:      num(form.cruiseAltFt),
      cruiseIas:        num(form.cruiseIas),
      fuelBurnLhr:      HAS_FUEL(cat) ? num(form.fuelBurnLhr) : 0,
      maxFuelL:         HAS_FUEL(cat) ? num(form.maxFuelL)    : 0,
      taxiFuelL:        HAS_FUEL(cat) ? num(form.taxiFuelL)   : 0,
      landingFuelL:     HAS_FUEL(cat) ? num(form.landingFuelL): 0,
      holdingMin:       HAS_FUEL(cat) ? num(form.holdingMin)  : 0,
      diversionMin:     HAS_FUEL(cat) ? num(form.diversionMin, 30) : 0,
      contingencyPct:   HAS_FUEL(cat) ? num(form.contingencyPct) : 0,
      serviceCeilingFt: HAS_ENGINE(cat) ? num(form.serviceCeilingFt) : 0,
      rocSlFpm:         HAS_ENGINE(cat) ? num(form.rocSlFpm)         : 0,
      rocCeilingFpm:    HAS_ENGINE(cat) ? num(form.rocCeilingFpm)    : 0,
      climbIas:         HAS_ENGINE(cat) ? num(form.climbIas)         : 0,
      climbFuelLhr:     HAS_ENGINE(cat) && HAS_FUEL(cat) ? num(form.climbFuelLhr) : 0,
      descentFpm:       HAS_ENGINE(cat) ? num(form.descentFpm) : 0,
      descentIas:       HAS_ENGINE(cat) ? num(form.descentIas) : 0,
      descentFuelLhr:   HAS_ENGINE(cat) && HAS_FUEL(cat) ? num(form.descentFuelLhr) : 0,
      bestGlideIas:     num(form.bestGlideIas),
      glideRatio:       num(form.glideRatio),
      takeoffSpeedKts:  num(form.takeoffSpeedKts),
      maxCrosswindKts:  Math.max(0, num(form.maxCrosswindKts)),
      climbFuelCeilingLhr: HAS_ENGINE(cat) && HAS_FUEL(cat) ? Math.max(0, num(form.climbFuelCeilingLhr)) : 0,
      unusableFuelL:    HAS_FUEL(cat) ? Math.max(0, num(form.unusableFuelL)) : 0,
      finalReserveMin:  HAS_FUEL(cat) ? Math.max(0, num(form.finalReserveMin)) : 0,
      takeoffDist50ftM: Math.max(0, num(form.takeoffDist50ftM)),
      landingDist50ftM: Math.max(0, num(form.landingDist50ftM)),
      vs0Kts: Math.max(0, num(form.vs0Kts)),
      vs1Kts: Math.max(0, num(form.vs1Kts)),
      vxKts: Math.max(0, num(form.vxKts)),
      vfeKts: Math.max(0, num(form.vfeKts)),
      vaKts: Math.max(0, num(form.vaKts)),
      vnoKts: Math.max(0, num(form.vnoKts)),
      vneKts: Math.max(0, num(form.vneKts)),
      fuelTypes:        HAS_FUEL(cat) ? form.fuelTypes : [],
      minRunwayM:       Math.max(0, Math.round(num(form.minRunwayM))),
      hardRunwayOnly:   form.hardRunwayOnly,
      transponder:      form.transponder || undefined,
      hasRadio:         vhfFromEquipment(equipmentOf(form)),
      wakeCategory:     form.wakeCategory || undefined,
      equipment:        equipmentOf(form),
      adsb:             form.adsb || undefined,
      colour:           form.colour.trim() || undefined,
      modeSHex:         /^[0-9A-Fa-f]{6}$/.test(form.modeSHex.trim()) ? form.modeSHex.trim().toUpperCase() : undefined,
      updatedAt:        Date.now(),
    }
    onSave(doc)
    onClose()
  }

  return (
    <NativeSheet
      isPresented={visible}
      onDismiss={onClose}
      title={profile ? 'Edit Aircraft' : 'New Aircraft'}
      testID="aircraft-edit-sheet"
      contentContainerStyle={styles.body}
    >
      <View style={styles.pohChooser} accessibilityRole="none">
        <Text style={styles.pohTitle}>Fill from your POH</Text>

        <TouchableOpacity style={[styles.pohRow, pohMethod === 'paste' && styles.pohRowOpen]} onPress={() => setPohMethod(m => (m === 'paste' ? null : 'paste'))}
          accessibilityRole="button" accessibilityState={{ expanded: pohMethod === 'paste' }} testID="aircraft-poh-assistant">
          <View style={styles.pohRowHead}><Text style={styles.pohRowName}>Use your AI assistant</Text><Text style={styles.pohBadge}>Recommended</Text></View>
          <Text style={styles.pohHint}>Share a prompt, attach the POH in your assistant, paste its answer back here. Nothing is uploaded to OpenVFR.</Text>
        </TouchableOpacity>
        {pohMethod === 'paste' && (
          <View style={styles.pohBox}>
            <Text style={styles.pohStep}>{POH_MODEL_ADVICE}</Text>
            <Text style={styles.pohStep}>1. Share the prompt to your AI assistant app (or copy it).</Text>
            <TouchableOpacity style={styles.pohBtn} onPress={sharePohPrompt}>
              <Text style={styles.btnTxt}>Share prompt</Text>
            </TouchableOpacity>
            <Text style={styles.pohStep}>2. In the assistant, attach the POH PDF and send the prompt.</Text>
            <Text style={styles.pohStep}>3. Copy the whole answer and paste it here:</Text>
            <TextInput
              style={[styles.input, styles.pohInput]}
              value={pohReply}
              onChangeText={t => { setPohReply(t); setPohError('') }}
              placeholder='{"name": "…", "cruiseIas": …}'
              placeholderTextColor={theme.textFaint}
              multiline
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel="Answer from your AI assistant"
            />
            <TouchableOpacity
              style={[styles.pohBtn, styles.btnPrimary, !pohReply.trim() && styles.btnDisabled]}
              disabled={!pohReply.trim()}
              onPress={applyPohReply}
            >
              <Text style={styles.btnPrimaryTxt}>Apply to the form</Text>
            </TouchableOpacity>
          </View>
        )}

        {mcpUrl && (
          <>
            <TouchableOpacity style={[styles.pohRow, pohMethod === 'connect' && styles.pohRowOpen]} onPress={() => setPohMethod(m => (m === 'connect' ? null : 'connect'))}
              accessibilityRole="button" accessibilityState={{ expanded: pohMethod === 'connect' }}>
              <View style={styles.pohRowHead}><Text style={styles.pohRowName}>Connect your AI assistant</Text></View>
              <Text style={styles.pohHint}>Your assistant creates the aircraft itself from the POH and you review it here. Connect it once, then ask.</Text>
            </TouchableOpacity>
            {pohMethod === 'connect' && (
              <View style={styles.pohBox}>
                <Text style={styles.pohStep}>{POH_MODEL_ADVICE}</Text>
                {ASSISTANT_STEPS.slice(0, 2).map((s, i) => <Text key={s} style={styles.pohStep}>{i + 1}. {s}</Text>)}
                <Text style={styles.pohStep}>3. Attach the POH and ask: “Add my aircraft from the attached POH.”</Text>
                <Text selectable style={styles.pohUrl}>{mcpUrl}</Text>
                <TouchableOpacity style={styles.pohBtn} onPress={() => { void Share.share({ message: mcpUrl }) }}>
                  <Text style={styles.btnTxt}>Share address</Text>
                </TouchableOpacity>
                <Text style={styles.pohHint}>The aircraft shows “Check before use” until you open and save it.</Text>
              </View>
            )}
          </>
        )}

        {!!pohError && <Text style={styles.fieldErr} accessibilityRole="alert">{pohError}</Text>}
      </View>
      {pohDone && (
        <Text style={styles.pohDone}>
          Fields filled. {Object.keys(pohNotes).length > 0 ? 'Check the marked fields against the POH, then save.' : 'Check them against the POH, then save.'}
        </Text>
      )}

      <SectionLabel text="Identity" />
      <FieldRow label="Name" value={form.name} error={errors.name} note={pohNotes.name} onChange={v => set('name', v)} placeholder="e.g. My Cessna 172" />
      <FieldRow label="Registration" value={form.registration} error={errors.registration} onChange={v => set('registration', v)} placeholder="SE-ABC" autoCap />
      <FieldRow label="ICAO Type" value={form.icaoType} note={pohNotes.icaoType} onChange={v => set('icaoType', v)} placeholder="C172" autoCap />
      {form.icaoType.trim() !== '' && !isIcaoType(normaliseIcaoType(form.icaoType)) && (
        <Text style={styles.pohHint}>Not a valid designator (2 to 4 characters, starting with a letter). A flight plan then uses ZZZZ and your text as the type.</Text>
      )}

      <Text style={styles.fieldLabel}>Category</Text>
      <Text style={styles.pohHint}>Pick the most specific type: a gyroplane is not a single-engine aeroplane.</Text>
      <View style={styles.catRow}>
        {CATEGORIES.map(c => (
          <TouchableOpacity
            key={c.value}
            style={[styles.catChip, form.category === c.value && styles.catChipActive]}
            onPress={() => setForm(f => ({ ...f, category: c.value, ...((Number(f.glideRatio) || 0) === 0 ? TYPICAL_GLIDE[c.value] ?? {} : {}) }))}
          >
            <Text style={[styles.catChipTxt, form.category === c.value && styles.catChipTxtActive]}>{c.label}</Text>
          </TouchableOpacity>
        ))}
      </View>

      <SectionLabel text="Performance" />
      <FieldRow label="Cruise Alt" unit="ft" value={form.cruiseAltFt} error={errors.cruiseAltFt} note={pohNotes.cruiseAltFt} numeric onChange={v => set('cruiseAltFt', v)} />
      <FieldRow label="Cruise IAS" unit="kts" value={form.cruiseIas} error={errors.cruiseIas} note={pohNotes.cruiseIas} numeric onChange={v => set('cruiseIas', v)} />
      <FieldRow label="Takeoff speed (0 = default)" unit="kts" value={form.takeoffSpeedKts} note={pohNotes.takeoffSpeedKts} numeric onChange={v => set('takeoffSpeedKts', v)} />
      <FieldRow label="Max crosswind (0 = not set)" unit="kts" value={form.maxCrosswindKts} note={pohNotes.maxCrosswindKts} numeric onChange={v => set('maxCrosswindKts', v)} />

      <SectionLabel text="Runway" />
      <FieldRow label="Min runway (0 = no limit)" unit="m" value={form.minRunwayM} numeric onChange={v => set('minRunwayM', v)} />
      <ChipRow
        label="Surface"
        options={[{ v: 'any', label: 'Any' }, { v: 'hard', label: 'Paved only' }]}
        value={form.hardRunwayOnly ? 'hard' : 'any'}
        onChange={v => set('hardRunwayOnly', v === 'hard')}
      />

      <FieldRow label="T/O distance over 50 ft (0 = not set)" unit="m" value={form.takeoffDist50ftM} note={pohNotes.takeoffDist50ftM} numeric onChange={v => set('takeoffDist50ftM', v)} />
      <FieldRow label="LDG distance from 50 ft (0 = not set)" unit="m" value={form.landingDist50ftM} note={pohNotes.landingDist50ftM} numeric onChange={v => set('landingDist50ftM', v)} />

      <SectionLabel text="V-speeds (kt IAS, 0 = not set)" />
      <FieldRow label="Vs0 (flaps)" unit="kts" value={form.vs0Kts} note={pohNotes.vs0Kts} numeric onChange={v => set('vs0Kts', v)} />
      <FieldRow label="Vs1 (clean)" unit="kts" value={form.vs1Kts} note={pohNotes.vs1Kts} numeric onChange={v => set('vs1Kts', v)} />
      <FieldRow label="Vx" unit="kts" value={form.vxKts} note={pohNotes.vxKts} numeric onChange={v => set('vxKts', v)} />
      <FieldRow label="Vfe" unit="kts" value={form.vfeKts} note={pohNotes.vfeKts} numeric onChange={v => set('vfeKts', v)} />
      <FieldRow label="Va" unit="kts" value={form.vaKts} note={pohNotes.vaKts} numeric onChange={v => set('vaKts', v)} />
      <FieldRow label="Vno" unit="kts" value={form.vnoKts} note={pohNotes.vnoKts} numeric onChange={v => set('vnoKts', v)} />
      <FieldRow label="Vne" unit="kts" value={form.vneKts} note={pohNotes.vneKts} numeric onChange={v => set('vneKts', v)} />

      <SectionLabel text="Equipment" />
      <ChipRow
        label="Transponder"
        options={[{ v: '', label: 'Not set' }, { v: 'none', label: 'None' }, { v: 'A', label: 'A' }, { v: 'C', label: 'C' }, { v: 'S', label: 'S' }]}
        value={form.transponder}
        onChange={v => set('transponder', v as FormState['transponder'])}
        unsetValue=""
      />

      <ChipRow
        label="Radio / nav"
        options={[{ v: 'unset', label: 'Not set' }, { v: 'N', label: 'None (N)' }, { v: 'custom', label: 'Choose' }, { v: 'S', label: 'Standard (S)' }]}
        value={form.equipmentMode}
        onChange={v => set('equipmentMode', v as FormState['equipmentMode'])}
        unsetValue="unset"
      />
      {form.equipmentMode === 'S' && <Text style={styles.pohHint}>{STANDARD_EQUIPMENT_NOTE}</Text>}
      {form.equipmentMode === 'custom' && (
        <View style={styles.catRow} accessibilityLabel="Radio and navigation equipment">
          {EQUIPMENT_LETTERS.map(e => {
            const on = form.equipmentLetters.includes(e.code)
            return (
              <TouchableOpacity
                key={e.code}
                style={[styles.catChip, on && styles.catChipActive]}
                onPress={() => set('equipmentLetters', on ? form.equipmentLetters.filter(c => c !== e.code) : [...form.equipmentLetters, e.code])}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
              >
                <Text style={[styles.catChipTxt, on && styles.catChipTxtActive]}>{e.code} {e.label}</Text>
              </TouchableOpacity>
            )
          })}
        </View>
      )}
      <ChipRow
        label="ADS-B"
        options={[{ v: '', label: 'None' }, ...(Object.keys(ADSB_LABELS) as AdsbCode[]).map(a => ({ v: a, label: a }))]}
        value={form.adsb}
        onChange={v => set('adsb', v as FormState['adsb'])}
      />

      <SectionLabel text="ICAO flight plan" />
      <ChipRow
        label="Wake category"
        options={[{ v: '', label: 'L: Light (default)' }, ...(['M', 'H', 'J'] as WakeCategory[]).map(w => ({ v: w, label: `${w}: ${WAKE_LABELS[w].split(' (')[0]}` }))]}
        value={form.wakeCategory === 'L' ? '' : form.wakeCategory}
        onChange={v => set('wakeCategory', v as FormState['wakeCategory'])}
      />
      <FieldRow label="Colour" value={form.colour} onChange={v => set('colour', v)} placeholder="White with blue stripes" />
      <FieldRow label="Mode S address (6 hex digits)" value={form.modeSHex} onChange={v => set('modeSHex', v)} placeholder="4A1B2C" autoCap />
      {(() => {
        const it = fplAircraftItems({ registration: form.registration, icaoType: form.icaoType, wakeCategory: form.wakeCategory || undefined, equipment: equipmentOf(form), transponder: form.transponder || undefined, adsb: form.adsb || undefined, colour: form.colour, modeSHex: form.modeSHex })
        return (
          <Text style={styles.pohHint}>
            Flight plan: 7 {it.identification || '-'} · 9 {it.type}/{it.wake} · 10 {it.equipment}/{it.surveillance}{it.colour ? ` · 19 A/${it.colour}` : ''}
            {it.missing.length > 0 ? ` Missing: ${it.missing.join('; ')}.` : ''}
          </Text>
        )
      })()}

      {HAS_FUEL(form.category) && (
        <>
          <SectionLabel text="Fuel" />
          <Text style={styles.fieldLabel}>Fuel types, in order of preference (tap to add or remove)</Text>
          <View style={styles.catRow}>
            {form.fuelTypes.map((code, idx) => (
              <View key={code} style={[styles.catChip, styles.catChipActive, styles.fuelChip]}>
                <TouchableOpacity onPress={() => set('fuelTypes', form.fuelTypes.filter(c => c !== code))} accessibilityLabel={`${preferenceLabel(idx)} choice ${FUEL_LABELS[code]}: remove`}>
                  <Text style={[styles.catChipTxt, styles.catChipTxtActive]}>{idx + 1} {FUEL_LABELS[code]}</Text>
                </TouchableOpacity>
                {idx > 0 && (
                  <TouchableOpacity
                    onPress={() => { const next = [...form.fuelTypes]; [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]]; set('fuelTypes', next) }}
                    accessibilityLabel={`Prefer ${FUEL_LABELS[code]}`}
                    hitSlop={8}
                  >
                    <Text style={[styles.catChipTxt, styles.catChipTxtActive]}> ↑</Text>
                  </TouchableOpacity>
                )}
              </View>
            ))}
            {FUEL_CODES.filter(c => !form.fuelTypes.includes(c)).map(code => (
              <TouchableOpacity key={code} style={styles.catChip} onPress={() => set('fuelTypes', normalizeFuelCodes([...form.fuelTypes, code]))}>
                <Text style={styles.catChipTxt}>{FUEL_LABELS[code]}</Text>
              </TouchableOpacity>
            ))}
          </View>
          <FieldRow label="Burn" unit="L/h" value={form.fuelBurnLhr} error={errors.fuelBurnLhr} note={pohNotes.fuelBurnLhr} numeric onChange={v => set('fuelBurnLhr', v)} />
          <FieldRow label="Max capacity" unit="L" value={form.maxFuelL} error={errors.maxFuelL} note={pohNotes.maxFuelL} numeric onChange={v => set('maxFuelL', v)} />
          <FieldRow label="Unusable (not in capacity)" unit="L" value={form.unusableFuelL} note={pohNotes.unusableFuelL} numeric onChange={v => set('unusableFuelL', v)} />
          <FieldRow label="Taxi / T/O" unit="L" value={form.taxiFuelL} note={pohNotes.taxiFuelL} numeric onChange={v => set('taxiFuelL', v)} />
          <FieldRow label="Reserve LDG" unit="L" value={form.landingFuelL} note={pohNotes.landingFuelL} numeric onChange={v => set('landingFuelL', v)} />
          <FieldRow label="Holding" unit="min" value={form.holdingMin} numeric onChange={v => set('holdingMin', v)} />
          <FieldRow label="Diversion" unit="min" value={form.diversionMin} numeric onChange={v => set('diversionMin', v)} />
          <FieldRow label="Final reserve (0 = none)" unit="min" value={form.finalReserveMin} numeric onChange={v => set('finalReserveMin', v)} />
          <FieldRow label="Contingency" unit="%" value={form.contingencyPct} numeric onChange={v => set('contingencyPct', v)} />
        </>
      )}

      {HAS_ENGINE(form.category) && (
        <>
          <SectionLabel text="Climb / Descent" />
          <FieldRow label="Service ceiling" unit="ft" value={form.serviceCeilingFt} note={pohNotes.serviceCeilingFt} numeric onChange={v => set('serviceCeilingFt', v)} />
          <FieldRow label="RoC at SL" unit="fpm" value={form.rocSlFpm} note={pohNotes.rocSlFpm} numeric onChange={v => set('rocSlFpm', v)} />
          <FieldRow label="RoC at ceiling" unit="fpm" value={form.rocCeilingFpm} note={pohNotes.rocCeilingFpm} numeric onChange={v => set('rocCeilingFpm', v)} />
          <FieldRow label="Climb IAS" unit="kts" value={form.climbIas} note={pohNotes.climbIas} numeric onChange={v => set('climbIas', v)} />
          {HAS_FUEL(form.category) && (
            <>
              <FieldRow label="Climb fuel burn" unit="L/h" value={form.climbFuelLhr} note={pohNotes.climbFuelLhr} numeric onChange={v => set('climbFuelLhr', v)} />
              <FieldRow label="Climb burn at ceiling (0 = same)" unit="L/h" value={form.climbFuelCeilingLhr} note={pohNotes.climbFuelCeilingLhr} numeric onChange={v => set('climbFuelCeilingLhr', v)} />
            </>
          )}
          <FieldRow label="Descent rate" unit="fpm" value={form.descentFpm} note={pohNotes.descentFpm} numeric onChange={v => set('descentFpm', v)} />
          <FieldRow label="Descent IAS" unit="kts" value={form.descentIas} note={pohNotes.descentIas} numeric onChange={v => set('descentIas', v)} />
          {HAS_FUEL(form.category) && (
            <FieldRow label="Descent fuel burn" unit="L/h" value={form.descentFuelLhr} note={pohNotes.descentFuelLhr} numeric onChange={v => set('descentFuelLhr', v)} />
          )}
        </>
      )}

      <SectionLabel text="Glide" />
      <FieldRow label="Best glide IAS (0 = not set)" unit="kts" value={form.bestGlideIas} note={pohNotes.bestGlideIas} numeric onChange={v => set('bestGlideIas', v)} />
      <FieldRow label="Glide ratio (0 = not set)" unit=":1" value={form.glideRatio} note={pohNotes.glideRatio} numeric onChange={v => set('glideRatio', v)} />

      {Object.keys(errors).length > 0 && (
        // The failing fields are usually scrolled out of view: say so next to the button.
        <Text style={[styles.fieldErr, { marginTop: theme.space3 }]} accessibilityRole="alert">
          Can't save yet: fix the highlighted fields ({Object.keys(errors).map(k => FIELD_LABELS[k] ?? k).join(', ')}).
        </Text>
      )}
      <View style={styles.actions}>
        <TouchableOpacity style={styles.btn} onPress={onClose}>
          <Text style={styles.btnTxt}>Cancel</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[styles.btn, styles.btnPrimary]} onPress={handleSave}>
          <Text style={styles.btnPrimaryTxt}>{profile ? 'Save' : 'Add'}</Text>
        </TouchableOpacity>
      </View>
      <View style={{ height: 24 }} />
    </NativeSheet>
  )
}

function ChipRow({ label, options, value, onChange, unsetValue }: {
  label: string
  options: { v: string; label: string }[]
  value: string
  onChange: (v: string) => void
  /** Tapping the chosen chip again sets this value (the "Not set" one), so a choice can be cleared. */
  unsetValue?: string
}) {
  const styles = useThemedStyles(makeStyles)
  return (
    <>
      <Text style={styles.fieldLabel}>{label}</Text>
      <View style={styles.catRow} accessibilityRole="radiogroup" accessibilityLabel={label}>
        {options.map(o => (
          <TouchableOpacity
            key={o.v}
            style={[styles.catChip, value === o.v && styles.catChipActive]}
            onPress={() => onChange(unsetValue !== undefined && value === o.v && o.v !== unsetValue ? unsetValue : o.v)}
            accessibilityRole="radio"
            accessibilityState={{ selected: value === o.v }}
          >
            <Text style={[styles.catChipTxt, value === o.v && styles.catChipTxtActive]}>{o.label}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </>
  )
}

function SectionLabel({ text }: { text: string }) {
  const styles = useThemedStyles(makeStyles)
  return <Text style={styles.sectionLabel}>{text}</Text>
}

function FieldRow({ label, unit, value, error, note, numeric, autoCap, placeholder, onChange }: {
  label: string; unit?: string; value: string; error?: string
  /** Why an imported POH value needs checking. */
  note?: string
  numeric?: boolean; autoCap?: boolean; placeholder?: string
  onChange: (v: string) => void
}) {
  const styles = useThemedStyles(makeStyles)
  return (
    <View style={styles.fieldWrap}>
      <View style={styles.fieldLabelRow}>
        <Text style={styles.fieldLabel}>{label}{unit ? ` (${unit})` : ''}</Text>
        {error && <Text style={styles.fieldErr}>{error}</Text>}
      </View>
      <TextInput
        style={[styles.input, error ? styles.inputError : null]}
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={theme.textFaint}
        keyboardType={numeric ? 'numeric' : 'default'}
        autoCapitalize={autoCap ? 'characters' : 'none'}
      />
      {!!note && <Text style={styles.fieldNote}>{note}</Text>}
    </View>
  )
}

function makeStyles(theme: ScaledTheme) {
 return {
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: {
    backgroundColor: theme.surfaceSheet,
    borderTopLeftRadius: 20, borderTopRightRadius: 20,
    borderTopWidth: 1, borderColor: theme.borderDefault,
    maxHeight: '90%',
  },
  handle: {
    width: 40, height: 4, borderRadius: 2,
    backgroundColor: theme.borderDefault,
    alignSelf: 'center', marginTop: 10, marginBottom: 4,
  },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: theme.space4, paddingVertical: theme.space2,
    borderBottomWidth: 1, borderBottomColor: theme.borderSubtle,
  },
  title: { color: theme.textPrimary, fontSize: theme.textMd, fontWeight: '700' },
  body: { paddingHorizontal: theme.space4, paddingTop: theme.space3 },
  sectionLabel: {
    color: theme.textFaint, fontSize: theme.textXs, fontWeight: '700',
    letterSpacing: 0.8, marginTop: theme.space3, marginBottom: theme.space1,
  },
  fieldWrap: { marginBottom: theme.space2 },
  fieldLabelRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  fieldLabel: { color: theme.textMuted, fontSize: theme.textXs, marginBottom: 3 },
  fieldErr: { color: theme.statusDanger, fontSize: theme.textXs },
  fieldNote: { color: theme.statusWarn, fontSize: theme.textXs, marginTop: 2 },
  pohChooser: { gap: theme.space2, marginBottom: theme.space2 },
  pohTitle: { color: theme.textPrimary, fontSize: theme.textSm, fontWeight: '700' },
  pohRow: { gap: 2, padding: theme.space2, borderRadius: theme.radiusMd, borderWidth: 1, borderColor: theme.borderDefault },
  pohRowOpen: { borderColor: theme.accentBlue },
  pohRowHead: { flexDirection: 'row', alignItems: 'center', gap: theme.space2 },
  pohRowName: { color: theme.textPrimary, fontSize: theme.textSm, fontWeight: '600' },
  pohBadge: { color: theme.statusOk, fontSize: theme.textXs },
  pohBadgeMuted: { color: theme.textFaint, fontSize: theme.textXs },
  pohUrl: { color: theme.textPrimary, fontSize: theme.textSm, padding: theme.space2, borderWidth: 1, borderColor: theme.borderDefault, borderRadius: theme.radiusSm },
  pohBox: {
    gap: theme.space2, padding: theme.space2, marginBottom: theme.space2,
    borderRadius: theme.radiusMd, borderWidth: 1, borderColor: theme.borderDefault,
  },
  pohStep: { color: theme.textSecondary, fontSize: theme.textXs },
  pohBtn: {
    alignItems: 'center', paddingVertical: 8,
    borderRadius: theme.radiusMd, borderWidth: 1, borderColor: theme.borderDefault,
  },
  pohInput: { minHeight: 90, textAlignVertical: 'top' },
  pohHint: { color: theme.textFaint, fontSize: theme.textXs },
  pohDone: { color: theme.statusOk, fontSize: theme.textXs, marginBottom: theme.space2 },
  btnDisabled: { opacity: 0.5 },
  input: {
    backgroundColor: theme.surfaceOverlay, borderWidth: 1, borderColor: theme.borderDefault,
    borderRadius: theme.radiusSm, paddingHorizontal: theme.space2, paddingVertical: 7,
    color: theme.textPrimary, fontSize: theme.textSm,
  },
  inputError: { borderColor: theme.statusDanger },
  catRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: theme.space2 },
  catChip: {
    paddingHorizontal: theme.space2, paddingVertical: 5,
    borderRadius: theme.radiusSm, borderWidth: 1, borderColor: theme.borderDefault,
    backgroundColor: theme.surfaceOverlay,
  },
  catChipActive: { borderColor: theme.accentBlue, backgroundColor: 'rgba(59,130,246,0.15)' },
  catChipTxt: { color: theme.textMuted, fontSize: theme.textXs },
  catChipTxtActive: { color: theme.accentBlue, fontWeight: '600' },
  fuelChip: { flexDirection: 'row', alignItems: 'center' },
  actions: { flexDirection: 'row', gap: theme.space2, marginTop: theme.space4 },
  btn: {
    flex: 1, alignItems: 'center', paddingVertical: 10,
    borderRadius: theme.radiusMd, borderWidth: 1, borderColor: theme.borderDefault,
  },
  btnTxt: { color: theme.textSecondary, fontSize: theme.textSm, fontWeight: '600' },
  btnPrimary: { backgroundColor: theme.accentBlue, borderColor: theme.accentBlue },
  btnPrimaryTxt: { color: '#fff', fontSize: theme.textSm, fontWeight: '700' },
} as const
}
