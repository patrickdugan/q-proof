/- Lean 4.35, Std only. Symbolic specification of Q-Proof signed contract histories,
   compact range commitments, quorum intersection bounds, conflict retention, and
   independently retained catalog checkpoints.

   Scope and limits:
   - This is an abstract mathematical model, NOT extracted TypeScript and NOT a proof
     of the TypeScript runtime, SQLite persistence, OpenSSL, or @noble/post-quantum.
   - Cryptographic assumptions (digest binding / collision resistance and SLH-DSA
     unforgeability under domain separation) are stated explicitly as structure
     parameters, never as global axioms.
   - Bitcoin consensus settlement and global freshness under message withholding remain
     outside this relation. -/
import Std

namespace ContractLifecycle

/-! ## 1. Core structures and scope binding -/

inductive StateKind where
  | genesis
  | amend
  | final
  deriving DecidableEq, Repr

structure Scope where
  network : Nat
  contract : Nat
  fundingTxid : Nat
  vout : Nat
  policy : Nat
  total : Nat
  roster : List Nat
  deriving DecidableEq

structure State where
  seq : Nat
  prev : Nat
  kind : StateKind
  application : Nat
  alloc : List Nat
  fee : Nat
  deriving DecidableEq

/-- Domain-separated signed message constructors (modeling disjoint FIPS 205 contexts). -/
inductive Message where
  | stateBatchV1 (scope : Scope) (first count prevId headId transcript : Nat)
  | stateHeadV1 (scope : Scope) (seq headId : Nat)
  | stateDirectV1 (scope : Scope) (state : State)
  | stateRangeV2 (scope : Scope) (first count prevId headId : Nat) (terminal : Bool) (root : Nat)
  | catalogCheckpointV1 (scope genesis capacity count catalog : Nat) (overflow : Bool)
  | capacityExpansionV1 (scope genesis oldCap newCap count catalog : Nat) (priorOverflow : Bool)
  deriving DecidableEq

/-- Domain separation: distinct protocol contexts never collide even for identical fields. -/
theorem contextSeparation
    (p : Scope) (a b c d e : Nat) (s : State) (t : Bool) (r : Nat) :
    Message.stateBatchV1 p a b c d e ≠ Message.stateHeadV1 p a d ∧
    Message.stateBatchV1 p a b c d e ≠ Message.stateDirectV1 p s ∧
    Message.stateBatchV1 p a b c d e ≠ Message.stateRangeV2 p a b c d t r ∧
    Message.stateHeadV1 p a d ≠ Message.stateRangeV2 p a b c d t r ∧
    Message.stateDirectV1 p s ≠ Message.stateRangeV2 p a b c d t r := by
  simp

/-- Property 1 (Scope binding): equal range statements force identical scope and range fields. -/
theorem scopeBindingRange {p q : Scope} {f1 f2 c1 c2 pr1 pr2 h1 h2 r1 r2 : Nat} {t1 t2 : Bool}
    (h : Message.stateRangeV2 p f1 c1 pr1 h1 t1 r1 = Message.stateRangeV2 q f2 c2 pr2 h2 t2 r2) :
    p = q ∧ f1 = f2 ∧ c1 = c2 ∧ pr1 = pr2 ∧ h1 = h2 ∧ t1 = t2 ∧ r1 = r2 := by
  cases h
  exact ⟨rfl, rfl, rfl, rfl, rfl, rfl, rfl⟩

/-- Scope binding for direct state approvals: distinct scopes cannot share a direct statement. -/
theorem scopeBindingDirect {p q : Scope} {s1 s2 : State}
    (h : Message.stateDirectV1 p s1 = Message.stateDirectV1 q s2) :
    p = q ∧ s1 = s2 := by
  cases h
  exact ⟨rfl, rfl⟩

/-- Parameterized binding hash model for state identifiers (no global axioms). -/
structure StateHashModel where
  stateId : Scope → State → Nat
  binding : ∀ {p1 p2 s1 s2}, stateId p1 s1 = stateId p2 s2 → p1 = p2 ∧ s1 = s2

/-- Under binding state IDs, two distinct scopes never produce the same state identifier. -/
theorem stateIdScopeBinding (H : StateHashModel) {p q : Scope} {s1 s2 : State}
    (h : H.stateId p s1 = H.stateId q s2) : p = q :=
  (H.binding h).1

/-! ## 2. Allocation conservation and contiguous approved histories -/

def allocSum : List Nat → Nat
  | [] => 0
  | x :: xs => x + allocSum xs

/-- A state is well-formed under scope `p` if it conserves `p.total` and obeys genesis/non-genesis rules. -/
structure ValidState (p : Scope) (s : State) : Prop where
  positiveTotal : 0 < p.total
  conserves : allocSum s.alloc + s.fee = p.total
  genesisRule : (s.seq = 0 → s.kind = .genesis ∧ s.prev = 0) ∧
                (s.seq ≠ 0 → s.kind ≠ .genesis)

/-- Property 2 (Allocation conservation): every valid state conserves the fixed funding total. -/
theorem allocationConservation {p : Scope} {s : State} (hs : ValidState p s) :
    allocSum s.alloc + s.fee = p.total :=
  hs.conserves

/-- One valid contiguous transition from `prior` to `next` under scope `p`. -/
structure ValidStep (H : StateHashModel) (p : Scope) (prior next : State) : Prop where
  nextValid : ValidState p next
  notAfterFinal : prior.kind ≠ .final
  seqSucc : next.seq = prior.seq + 1
  prevLink : next.prev = H.stateId p prior

/-- A contiguous approved history from `prior` through the list of states `ss`. -/
inductive ContiguousFrom (H : StateHashModel) (p : Scope) : State → List State → Prop where
  | nil (prior : State) : ContiguousFrom H p prior []
  | cons {prior s : State} {rest : List State}
      (step : ValidStep H p prior s)
      (tail : ContiguousFrom H p s rest) :
      ContiguousFrom H p prior (s :: rest)

/-- Property 2b (History-wide allocation conservation): every state in a valid contiguous history conserves total. -/
theorem contiguousConservation {H : StateHashModel} {p : Scope} {prior : State} {ss : List State}
    (hc : ContiguousFrom H p prior ss) :
    ∀ s ∈ ss, allocSum s.alloc + s.fee = p.total := by
  induction hc with
  | nil _ =>
    intro s hs
    cases hs
  | cons step _ ih =>
    intro s hs
    rcases List.mem_cons.mp hs with rfl | hmem
    · exact step.nextValid.conserves
    · exact ih s hmem

/-- Property 3a (Contiguous sequence numbering): every state in a contiguous history has seq = prior.seq + idx + 1. -/
theorem contiguousSeq {H : StateHashModel} {p : Scope} {prior : State} {ss : List State}
    (hc : ContiguousFrom H p prior ss) :
    ∀ (i : Nat) (hi : i < ss.length), (ss[i]'hi).seq = prior.seq + i + 1 := by
  induction hc with
  | nil _ =>
    intro i hi
    cases hi
  | @cons prior s rest step tail ih =>
    intro i hi
    cases i with
    | zero =>
      simpa [Nat.add_assoc] using step.seqSucc
    | succ j =>
      have hj : j < rest.length := Nat.lt_of_succ_lt_succ hi
      have hrec := ih j hj
      show rest[j].seq = prior.seq + (j + 1) + 1
      rw [hrec, step.seqSucc]
      omega

/-- Property 3b (No extension past terminal intent): a final state cannot appear before the end of a contiguous history. -/
theorem noExtensionAfterFinal {H : StateHashModel} {p : Scope} {prior : State} {ss : List State}
    (hc : ContiguousFrom H p prior ss) :
    ∀ (i : Nat) (hi : i < ss.length), (ss[i]'hi).kind = .final → i + 1 = ss.length := by
  induction hc with
  | nil _ =>
    intro i hi
    cases hi
  | @cons prior s rest step tail ih =>
    intro i hi hfin
    cases i with
    | zero =>
      cases tail with
      | nil => rfl
      | cons nextStep _ =>
        have : s.kind = .final := hfin
        exact False.elim (nextStep.notAfterFinal this)
    | succ j =>
      have hj : j < rest.length := Nat.lt_of_succ_lt_succ hi
      have hrec := ih j hj hfin
      simp only [List.length_cons]
      omega

/-- Every state in a contiguous history from genesis has positive sequence number. -/
theorem contiguousFromGenesisPositive {H : StateHashModel} {p : Scope} {g : State} {ss : List State}
    (hg : g.seq = 0) (hc : ContiguousFrom H p g ss) :
    ∀ s ∈ ss, 0 < s.seq := by
  intro s hs
  obtain ⟨i, hi, rfl⟩ := List.getElem_of_mem hs
  have hseq := contiguousSeq hc i hi
  omega

/-! ## 3. Equivalent batch segmentation invariance -/

/-- The flat set (predicate) of states carried by a collection of verified ranges/batches. -/
def StateSet (batches : List (List State)) (s : State) : Prop :=
  ∃ b ∈ batches, s ∈ b

/-- Two verified batch/range collections represent equivalent segmentations when they contain the same approved states. -/
def SameSegmentation (b1 b2 : List (List State)) : Prop :=
  ∀ s : State, StateSet b1 s ↔ StateSet b2 s

/-- Same-sequence, same-predecessor, or post-terminal conflict over an approved state collection. -/
def HasHistoryConflict (batches : List (List State)) : Prop :=
  (∃ s1 s2, StateSet batches s1 ∧ StateSet batches s2 ∧ s1 ≠ s2 ∧ (s1.seq = s2.seq ∨ s1.prev = s2.prev)) ∨
  (∃ sf sl, StateSet batches sf ∧ StateSet batches sl ∧ sf.kind = .final ∧ sf.seq < sl.seq)

/-- A valid replayed prefix from genesis `g` using only states present in `batches`, with no higher state in `batches`. -/
structure ReplayedPrefix (H : StateHashModel) (p : Scope) (g : State) (batches : List (List State)) (hist : List State) : Prop where
  noConflict : ¬ HasHistoryConflict batches
  contiguous : ContiguousFrom H p g hist
  allInBatches : ∀ s ∈ hist, StateSet batches s
  complete : ∀ s, StateSet batches s → s ∈ hist

/-- Property 4a (Segmentation invariance of conflicts): equivalent batch segmentations have identical conflict status. -/
theorem segmentationConflictInvariant {b1 b2 : List (List State)} (heq : SameSegmentation b1 b2) :
    HasHistoryConflict b1 ↔ HasHistoryConflict b2 := by
  constructor
  · rintro (⟨s1, s2, h1, h2, hne, hcol⟩ | ⟨sf, sl, hf, hl, hfin, hlt⟩)
    · exact Or.inl ⟨s1, s2, (heq s1).mp h1, (heq s2).mp h2, hne, hcol⟩
    · exact Or.inr ⟨sf, sl, (heq sf).mp hf, (heq sl).mp hl, hfin, hlt⟩
  · rintro (⟨s1, s2, h1, h2, hne, hcol⟩ | ⟨sf, sl, hf, hl, hfin, hlt⟩)
    · exact Or.inl ⟨s1, s2, (heq s1).mpr h1, (heq s2).mpr h2, hne, hcol⟩
    · exact Or.inr ⟨sf, sl, (heq sf).mpr hf, (heq sl).mpr hl, hfin, hlt⟩

/-- Property 4b (Segmentation invariance of replay): equivalent batch segmentations admit the exact same replayed history. -/
theorem segmentationReplayInvariant {H : StateHashModel} {p : Scope} {g : State}
    {b1 b2 : List (List State)} {hist : List State} (heq : SameSegmentation b1 b2) :
    ReplayedPrefix H p g b1 hist ↔ ReplayedPrefix H p g b2 hist := by
  constructor
  · intro hr
    exact ⟨fun hc => hr.noConflict ((segmentationConflictInvariant heq).mpr hc),
           hr.contiguous,
           fun s hs => (heq s).mp (hr.allInBatches s hs),
           fun s hs => hr.complete s ((heq s).mpr hs)⟩
  · intro hr
    exact ⟨fun hc => hr.noConflict ((segmentationConflictInvariant heq).mp hc),
           hr.contiguous,
           fun s hs => (heq s).mpr (hr.allInBatches s hs),
           fun s hs => hr.complete s ((heq s).mp hs)⟩

/-! ## 4. Conditional uniqueness under explicit quorum assumptions (general n, k, f) -/

/-- A subset of `{0, ..., n-1}` of size at least `k`. -/
structure QuorumSet (n k : Nat) (A : List Nat) : Prop where
  nodup : A.Nodup
  enough : k ≤ A.length
  bounded : ∀ m ∈ A, m < n

/-- A set of at most `f` equivocating members inside `{0, ..., n-1}`. -/
structure FaultSet (n f : Nat) (F : List Nat) : Prop where
  nodup : F.Nodup
  atMost : F.length ≤ f
  bounded : ∀ m ∈ F, m < n

private theorem nodup_length_le_subset :
    ∀ {A B : List Nat}, A.Nodup → (∀ x ∈ A, x ∈ B) → A.length ≤ B.length := by
  intro A
  induction A with
  | nil =>
    intro B _ _
    exact Nat.zero_le _
  | cons a as ih =>
    intro B hnd hsub
    rw [List.nodup_cons] at hnd
    have haB : a ∈ B := hsub a (List.mem_cons_self ..)
    have hsub' : ∀ x ∈ as, x ∈ B.erase a := by
      intro x hx
      have hne : x ≠ a := fun h => hnd.1 (h ▸ hx)
      exact (List.mem_erase_of_ne hne).mpr (hsub x (List.mem_cons_of_mem a hx))
    have hlen := ih hnd.2 hsub'
    have herase : (B.erase a).length + 1 = B.length := by
      rw [List.length_erase_of_mem haB]
      have hpos : 0 < B.length := List.length_pos_of_mem haB
      omega
    simp only [List.length_cons]
    omega

private theorem nodup_length_le_range (L : List Nat) (n : Nat)
    (hnd : L.Nodup) (hlt : ∀ x ∈ L, x < n) : L.length ≤ n := by
  have hsub : ∀ x ∈ L, x ∈ List.range n := fun x hx => List.mem_range.mpr (hlt x hx)
  simpa using nodup_length_le_subset hnd hsub

private theorem nodup_map_inj {f : Nat → Nat} (hinj : ∀ a b, f a = f b → a = b) :
    ∀ {L : List Nat}, L.Nodup → (L.map f).Nodup := by
  intro L
  induction L with
  | nil => intro _; exact List.nodup_nil
  | cons x xs ih =>
    intro hnd
    rw [List.nodup_cons] at hnd
    rw [List.map_cons, List.nodup_cons]
    refine ⟨?_, ih hnd.2⟩
    intro hmem
    obtain ⟨y, hy, hyEq⟩ := List.mem_map.mp hmem
    have : y = x := hinj y x hyEq
    exact hnd.1 (this ▸ hy)

private theorem length_filter_partition {α : Type} (p : α → Bool) :
    ∀ L : List α, (L.filter p).length + (L.filter (fun x => !p x)).length = L.length := by
  intro L
  induction L with
  | nil => rfl
  | cons x xs ih =>
    cases hpx : p x <;> simp [hpx] <;> omega

/-- Combinatorial quorum intersection lemma: if `2 * k > n + f`, any two k-quorums out of `n`
    share an honest member outside any fault set `F` of size `≤ f`. -/
theorem quorumHonestIntersection {n k f : Nat} {A B F : List Nat}
    (hA : QuorumSet n k A) (hB : QuorumSet n k B) (hF : FaultSet n f F)
    (hbound : n + f < 2 * k) :
    ∃ m, m ∈ A ∧ m ∈ B ∧ m ∉ F := by
  apply Classical.byContradiction
  intro hno
  let AinB := A.filter (fun m => decide (m ∈ B))
  let AnotB := A.filter (fun m => !decide (m ∈ B))
  have hsplit : A.length = AinB.length + AnotB.length :=
    (length_filter_partition (fun m => decide (m ∈ B)) A).symm
  have hAinB_nd : AinB.Nodup := hA.nodup.filter _
  have hAinB_sub_F : ∀ x ∈ AinB, x ∈ F := by
    intro x hx
    have ⟨hxA, hxB⟩ := List.mem_filter.mp hx
    have hxB' : x ∈ B := of_decide_eq_true hxB
    apply Classical.byContradiction
    intro hxF
    exact hno ⟨x, hxA, hxB', hxF⟩
  have hAinB_le_f : AinB.length ≤ f :=
    Nat.le_trans (nodup_length_le_subset hAinB_nd hAinB_sub_F) hF.atMost
  have hAnotB_nd : AnotB.Nodup := hA.nodup.filter _
  have hdisj : ∀ x ∈ AnotB, x ∉ B := by
    intro x hx
    have ⟨_, hxnotB⟩ := List.mem_filter.mp hx
    intro hxB
    simp [hxB] at hxnotB
  have hcat_nd : (AnotB ++ B).Nodup := by
    rw [List.nodup_append]
    exact ⟨hAnotB_nd, hB.nodup, fun a ha b hb hab => hdisj a ha (hab ▸ hb)⟩
  have hcat_lt : ∀ x ∈ AnotB ++ B, x < n := by
    intro x hx
    rcases List.mem_append.mp hx with hx1 | hx2
    · exact hA.bounded x (List.mem_filter.mp hx1).1
    · exact hB.bounded x hx2
  have hsum_le_n : AnotB.length + B.length ≤ n := by
    have h := nodup_length_le_range (AnotB ++ B) n hcat_nd hcat_lt
    simpa [List.length_append] using h
  have hAk : k ≤ A.length := hA.enough
  have hBk : k ≤ B.length := hB.enough
  omega

/-- Explicit cryptographic and honesty assumptions for conditional uniqueness. -/
structure QuorumAssumptions (n f : Nat) (F : List Nat) (verified signed : Nat → Scope → Nat → State → Prop) : Prop where
  faultBound : FaultSet n f F
  unforgeableHonest : ∀ m p seq s, m < n → m ∉ F → verified m p seq s → signed m p seq s
  honestSingleVote : ∀ m p seq s1 s2, m < n → m ∉ F → signed m p seq s1 → signed m p seq s2 → s1 = s2

/-- Property 5a (Conditional uniqueness): under `2 * k > n + f` and explicit unforgeability + honest single-vote
    assumptions, no two distinct states can both obtain verified k-quorums at the same `(scope, seq)`. -/
theorem conditionalUniqueness
    {n k f : Nat} {F A B : List Nat} {verified signed : Nat → Scope → Nat → State → Prop}
    {p : Scope} {seq : Nat} {s1 s2 : State}
    (trust : QuorumAssumptions n f F verified signed)
    (hbound : n + f < 2 * k)
    (hA : QuorumSet n k A) (hB : QuorumSet n k B)
    (hv1 : ∀ m ∈ A, verified m p seq s1)
    (hv2 : ∀ m ∈ B, verified m p seq s2) :
    s1 = s2 := by
  obtain ⟨m, hmA, hmB, hmNotF⟩ := quorumHonestIntersection hA hB trust.faultBound hbound
  have hmLt : m < n := hA.bounded m hmA
  have hs1 : signed m p seq s1 := trust.unforgeableHonest m p seq s1 hmLt hmNotF (hv1 m hmA)
  have hs2 : signed m p seq s2 := trust.unforgeableHonest m p seq s2 hmLt hmNotF (hv2 m hmB)
  exact trust.honestSingleVote m p seq s1 s2 hmLt hmNotF hs1 hs2

/-- Property 5b (Tightness / converse obstruction): when `2 * k ≤ n + f` (with `k ≤ n`),
    there exist valid k-quorums `A, B` and a fault set `F` of size `≤ f` covering all of `A ∩ B`. -/
theorem quorumObstruction {n k f : Nat} (hkn : k ≤ n) (hviol : 2 * k ≤ n + f) :
    ∃ A B F : List Nat,
      QuorumSet n k A ∧ QuorumSet n k B ∧ FaultSet n f F ∧
      (∀ m, m ∈ A → m ∈ B → m ∈ F) := by
  let A := List.range k
  let B := (List.range k).map (fun i => (n - k) + i)
  let F := (List.range (k - (n - k))).map (fun i => (n - k) + i)
  refine ⟨A, B, F, ?_, ?_, ?_, ?_⟩
  · refine ⟨List.nodup_range, by simp [A], fun m hm => Nat.lt_of_lt_of_le (List.mem_range.mp hm) hkn⟩
  · refine ⟨nodup_map_inj (fun a b h => by omega) List.nodup_range, by simp [B], ?_⟩
    intro m hm
    obtain ⟨i, hi, rfl⟩ := List.mem_map.mp hm
    have hi' := List.mem_range.mp hi
    omega
  · refine ⟨nodup_map_inj (fun a b h => by omega) List.nodup_range, ?_, ?_⟩
    · simp only [F, List.length_map, List.length_range]
      omega
    · intro m hm
      obtain ⟨i, hi, rfl⟩ := List.mem_map.mp hm
      have hi' := List.mem_range.mp hi
      omega
  · intro m hmA hmB
    have h1 : m < k := List.mem_range.mp hmA
    obtain ⟨i, hi, rfl⟩ := List.mem_map.mp hmB
    have hi' := List.mem_range.mp hi
    refine List.mem_map.mpr ⟨i, List.mem_range.mpr (by omega), rfl⟩

/-! ## 5. Catalog checkpoints, conflict retention, and regression rejection -/

structure CatalogPin where
  scope : Nat
  genesis : Nat
  capacity : Nat
  deriving DecidableEq

/-- Entries in the append-only catalog log: either an imported range or an authorized capacity expansion. -/
inductive CatalogEntry where
  | range (bid aid : Nat) (slots : List (Nat × Nat))
  | expand (oldCap newCap expansionId : Nat)
  deriving DecidableEq

/-- A known same-slot commitment conflict present in a catalog. -/
def HasCatalogConflict (cat : List CatalogEntry) : Prop :=
  ∃ (e1 e2 : CatalogEntry) (seq sid1 sid2 : Nat),
    e1 ∈ cat ∧ e2 ∈ cat ∧
    (∃ b1 a1 slots1, e1 = .range b1 a1 slots1 ∧ (seq, sid1) ∈ slots1) ∧
    (∃ b2 a2 slots2, e2 = .range b2 a2 slots2 ∧ (seq, sid2) ∈ slots2) ∧
    sid1 ≠ sid2

/-- Property 6 (Retention of known conflicting commitments): append-only catalog extensions
    (including authorized capacity expansion) never erase an observed commitment conflict. -/
theorem conflictRetentionAppend {cat extra : List CatalogEntry}
    (hc : HasCatalogConflict cat) : HasCatalogConflict (cat ++ extra) := by
  obtain ⟨e1, e2, seq, sid1, sid2, h1, h2, hr1, hr2, hne⟩ := hc
  exact ⟨e1, e2, seq, sid1, sid2,
         List.mem_append_left extra h1,
         List.mem_append_left extra h2,
         hr1, hr2, hne⟩

/-- Abstract catalog digest chain parameterized by explicit binding assumptions. -/
structure CatalogHashModel where
  anchor0 : CatalogPin → Nat
  stepRange : Nat → Nat → Nat → Nat
  stepExpand : Nat → Nat → Nat → Nat → Nat
  anchorInj : ∀ {p1 p2}, anchor0 p1 = anchor0 p2 → p1 = p2
  rangeInj : ∀ {h1 h2 b1 b2 a1 a2}, stepRange h1 b1 a1 = stepRange h2 b2 a2 → h1 = h2 ∧ b1 = b2 ∧ a1 = a2
  expandInj : ∀ {h1 h2 o1 o2 n1 n2 e1 e2},
    stepExpand h1 o1 n1 e1 = stepExpand h2 o2 n2 e2 → h1 = h2 ∧ o1 = o2 ∧ n1 = n2 ∧ e1 = e2
  disjointAnchorRange : ∀ p h b a, anchor0 p ≠ stepRange h b a
  disjointAnchorExpand : ∀ p h o n e, anchor0 p ≠ stepExpand h o n e
  disjointRangeExpand : ∀ h1 b a h2 o n e, stepRange h1 b a ≠ stepExpand h2 o n e

def catalogStep (C : CatalogHashModel) (h : Nat) : CatalogEntry → Nat
  | .range bid aid _ => C.stepRange h bid aid
  | .expand oldCap newCap expId => C.stepExpand h oldCap newCap expId

def foldCatalog (C : CatalogHashModel) (acc : Nat) : List CatalogEntry → Nat
  | [] => acc
  | e :: rest => foldCatalog C (catalogStep C acc e) rest

def catalogCommit (C : CatalogHashModel) (pin : CatalogPin) (cat : List CatalogEntry) : Nat :=
  foldCatalog C (C.anchor0 pin) cat

private theorem foldCatalog_append (C : CatalogHashModel) (acc : Nat) (l1 l2 : List CatalogEntry) :
    foldCatalog C acc (l1 ++ l2) = foldCatalog C (foldCatalog C acc l1) l2 := by
  induction l1 generalizing acc with
  | nil => rfl
  | cons e rest ih => exact ih (catalogStep C acc e)

/-- Two entries that match on digest step must have equal metadata (bid/aid or expansion fields). -/
def EntryMetaEq : CatalogEntry → CatalogEntry → Prop
  | .range b1 a1 _, .range b2 a2 _ => b1 = b2 ∧ a1 = a2
  | .expand o1 n1 e1, .expand o2 n2 e2 => o1 = o2 ∧ n1 = n2 ∧ e1 = e2
  | _, _ => False

/-- Pairwise metadata agreement across two ordered catalog prefixes. -/
inductive CatalogMetaEq : List CatalogEntry → List CatalogEntry → Prop where
  | nil : CatalogMetaEq [] []
  | cons {e1 e2 : CatalogEntry} {l1 l2 : List CatalogEntry}
      (he : EntryMetaEq e1 e2) (hl : CatalogMetaEq l1 l2) :
      CatalogMetaEq (e1 :: l1) (e2 :: l2)

private theorem catalogMetaEq_append {l1 l2 r1 r2 : List CatalogEntry}
    (h1 : CatalogMetaEq l1 l2) (h2 : CatalogMetaEq r1 r2) :
    CatalogMetaEq (l1 ++ r1) (l2 ++ r2) := by
  induction h1 with
  | nil => exact h2
  | cons he _ ih => exact CatalogMetaEq.cons he ih

private theorem catalogStep_inj (C : CatalogHashModel) {h1 h2 : Nat} {e1 e2 : CatalogEntry}
    (heq : catalogStep C h1 e1 = catalogStep C h2 e2) :
    h1 = h2 ∧ EntryMetaEq e1 e2 := by
  cases e1 <;> cases e2
  · obtain ⟨hh, hb, ha⟩ := C.rangeInj heq
    exact ⟨hh, hb, ha⟩
  · exact False.elim (C.disjointRangeExpand _ _ _ _ _ _ _ heq)
  · exact False.elim (C.disjointRangeExpand _ _ _ _ _ _ _ heq.symm)
  · obtain ⟨hh, ho, hn, he⟩ := C.expandInj heq
    exact ⟨hh, ho, hn, he⟩

private theorem list_eq_nil_or_snoc (l : List CatalogEntry) :
    l = [] ∨ ∃ init last, l = init ++ [last] := by
  induction l with
  | nil => exact Or.inl rfl
  | cons x xs ih =>
    rcases ih with rfl | ⟨init, last, rfl⟩
    · exact Or.inr ⟨[], x, rfl⟩
    · exact Or.inr ⟨x :: init, last, rfl⟩

/-- Catalog commitment binds both the exact length and exact ordered sequence of entry metadata. -/
theorem catalogCommitBinding (C : CatalogHashModel) {pin : CatalogPin} :
    ∀ (n : Nat) {c1 c2 : List CatalogEntry},
      c1.length = n →
      catalogCommit C pin c1 = catalogCommit C pin c2 →
      c1.length = c2.length ∧ CatalogMetaEq c1 c2 := by
  intro n
  induction n with
  | zero =>
    intro c1 c2 hlen heq
    cases c1 with
    | nil =>
      rcases list_eq_nil_or_snoc c2 with rfl | ⟨ys, e', rfl⟩
      · exact ⟨rfl, CatalogMetaEq.nil⟩
      · unfold catalogCommit at heq
        rw [foldCatalog_append] at heq
        cases e' with
        | range b a _ => exact False.elim (C.disjointAnchorRange _ _ _ _ heq)
        | expand o n ex => exact False.elim (C.disjointAnchorExpand _ _ _ _ _ heq)
    | cons _ _ => simp at hlen
  | succ k ih =>
    intro c1 c2 hlen heq
    rcases list_eq_nil_or_snoc c1 with rfl | ⟨xs, e, rfl⟩
    · simp at hlen
    · rcases list_eq_nil_or_snoc c2 with rfl | ⟨ys, e', rfl⟩
      · unfold catalogCommit at heq
        rw [foldCatalog_append] at heq
        cases e with
        | range b a _ => exact False.elim (C.disjointAnchorRange _ _ _ _ heq.symm)
        | expand o n ex => exact False.elim (C.disjointAnchorExpand _ _ _ _ _ heq.symm)
      · unfold catalogCommit at heq
        rw [foldCatalog_append, foldCatalog_append] at heq
        change catalogStep C (foldCatalog C (C.anchor0 pin) xs) e =
               catalogStep C (foldCatalog C (C.anchor0 pin) ys) e' at heq
        obtain ⟨hprev, hmeta⟩ := catalogStep_inj C heq
        have hxlen : xs.length = k := by
          simp at hlen
          omega
        obtain ⟨hxyLen, hfor⟩ := ih hxlen hprev
        refine ⟨by simp [hxyLen], ?_⟩
        exact catalogMetaEq_append hfor (CatalogMetaEq.cons hmeta CatalogMetaEq.nil)

structure CatalogCheckpoint where
  count : Nat
  commitment : Nat
  overflow : Bool
  deriving DecidableEq

/-- Has an authorized capacity expansion occurred strictly after ordinal `c`? -/
def HasExpansionAfter (cat : List CatalogEntry) (c : Nat) : Prop :=
  ∃ o n ex, CatalogEntry.expand o n ex ∈ cat.drop c

/-- A catalog `cat` with current overflow flag `curOverflow` satisfies an independently
    authenticated external checkpoint `cp`. -/
structure CheckpointSatisfied (C : CatalogHashModel) (pin : CatalogPin)
    (cat : List CatalogEntry) (curOverflow : Bool) (cp : CatalogCheckpoint) : Prop where
  countReached : cp.count ≤ cat.length
  prefixMatch : catalogCommit C pin (cat.take cp.count) = cp.commitment
  overflowMonotone : cp.overflow = true → curOverflow = true ∨ HasExpansionAfter cat cp.count

/-- Property 7a (Rejection of history truncation): no catalog shorter than `cp.count` can satisfy `cp`. -/
theorem rejectTruncation {C : CatalogHashModel} {pin : CatalogPin}
    {cat : List CatalogEntry} {ov : Bool} {cp : CatalogCheckpoint}
    (hshort : cat.length < cp.count) :
    ¬ CheckpointSatisfied C pin cat ov cp :=
  fun h => Nat.not_le_of_lt hshort h.countReached

/-- Property 7b (Rejection of history regression / dropped conflict): if `cp` was captured from an
    honest catalog `orig` at count `c ≤ orig.length`, any catalog `alt` satisfying `cp` MUST have
    exact metadata agreement on its entire length-`c` prefix (so dropping or altering a conflicting
    entry at ordinal `≤ c` is impossible, even if the application head is unchanged). -/
theorem rejectHistoryRegression {C : CatalogHashModel} {pin : CatalogPin}
    {orig alt : List CatalogEntry} {ovOrig ovAlt : Bool} {cp : CatalogCheckpoint}
    (hOrig : CheckpointSatisfied C pin orig ovOrig cp)
    (hAlt : CheckpointSatisfied C pin alt ovAlt cp) :
    CatalogMetaEq (orig.take cp.count) (alt.take cp.count) := by
  have heq : catalogCommit C pin (orig.take cp.count) = catalogCommit C pin (alt.take cp.count) :=
    hOrig.prefixMatch.trans hAlt.prefixMatch.symm
  exact (catalogCommitBinding C (orig.take cp.count).length rfl heq).2

/-- Property 7c (Overflow latch non-reversion): if `cp.overflow = true` and no authorized expansion
    occurred after `cp.count`, reverting `curOverflow` to `false` is rejected. -/
theorem rejectUnauthorizedOverflowReset {C : CatalogHashModel} {pin : CatalogPin}
    {cat : List CatalogEntry} {cp : CatalogCheckpoint}
    (hov : cp.overflow = true) (hnoExp : ¬ HasExpansionAfter cat cp.count) :
    ¬ CheckpointSatisfied C pin cat false cp := by
  intro hsat
  rcases hsat.overflowMonotone hov with hfalse | hexp
  · cases hfalse
  · exact hnoExp hexp

/-! ## 6. Separation of membership evidence vs complete historical validity -/

/-- A signed selective opening authenticates that the roster signed a range manifest whose
    Merkle root commits to `(seq, sid)` at position `seq - first`. It inspects NO state body. -/
structure OpeningValid (verified : Scope → Nat → Prop) (merkleMember : Nat → Nat → Nat → Prop)
    (p : Scope) (root seq sid : Nat) : Prop where
  manifestSigned : verified p root
  slotCommitted : merkleMember root seq sid

/-- Full range validity additionally requires an actual valid state body `s` conserving allocation
    and hashing to `sid`. -/
structure FullSlotValid (H : StateHashModel) (verified : Scope → Nat → Prop)
    (merkleMember : Nat → Nat → Nat → Prop) (p : Scope) (root seq sid : Nat) : Prop where
  opening : OpeningValid verified merkleMember p root seq sid
  body : ∃ s : State, ValidState p s ∧ s.seq = seq ∧ H.stateId p s = sid

/-- Property 8 (Constructive separation): for ANY binding state-hash model `H`,
    authenticated slot commitment membership (`OpeningValid`) does NOT imply
    complete historical or semantic validity (`FullSlotValid`).
    Exhibits a concrete non-conserving state body whose commitment has a valid
    signed selective opening yet cannot satisfy `FullSlotValid`. -/
theorem membershipDoesNotImplyFullValidity (H : StateHashModel) :
    ∃ (verified : Scope → Nat → Prop)
      (merkleMember : Nat → Nat → Nat → Prop) (p : Scope) (root seq sid : Nat),
      0 < p.total ∧
      OpeningValid verified merkleMember p root seq sid ∧
      ¬ FullSlotValid H verified merkleMember p root seq sid := by
  let p0 : Scope := ⟨1, 2, 3, 0, 4, 100, [10, 20]⟩
  let sBad : State := ⟨8, 77, .amend, 42, [1, 1], 0⟩
  let sidBad : Nat := H.stateId p0 sBad
  let verified : Scope → Nat → Prop := fun p r => p = p0 ∧ r = 999
  let merkleMember : Nat → Nat → Nat → Prop := fun r seq sid => r = 999 ∧ seq = 8 ∧ sid = sidBad
  refine ⟨verified, merkleMember, p0, 999, 8, sidBad, by decide, ⟨⟨rfl, rfl⟩, ⟨rfl, rfl, rfl⟩⟩, ?_⟩
  intro hfull
  obtain ⟨s, hvalid, _, hhash⟩ := hfull.body
  have hEq : s = sBad := (H.binding hhash).2
  subst hEq
  have hcons := hvalid.conserves
  simp [sBad, p0, allocSum] at hcons

/-- Constructive separation from Bitcoin settlement: a valid contiguous history
    is consistent with a different on-chain settlement outcome. -/
theorem noSettlementGuarantee {H : StateHashModel} {p : Scope} {g : State} {ss : List State}
    (hc : ContiguousFrom H p g ss) :
    ∃ settledAlloc : List Nat, ContiguousFrom H p g ss ∧ settledAlloc ≠ [p.total] :=
  ⟨[], hc, by simp⟩

/-- Non-vacuity witness: a concrete 2-state contiguous history conserving total=100,
    its segmentation equivalence, and a satisfied catalog checkpoint. -/
theorem attainableLifecycle (H : StateHashModel) (C : CatalogHashModel) :
    let p : Scope := ⟨1, 2, 3, 0, 4, 100, [10, 20]⟩
    let g : State := ⟨0, 0, .genesis, 5, [50, 49], 1⟩
    let s1 : State := ⟨1, H.stateId p g, .amend, 6, [40, 59], 1⟩
    let s2 : State := ⟨2, H.stateId p s1, .final, 7, [30, 69], 1⟩
    let pin : CatalogPin := ⟨1, H.stateId p g, 32⟩
    let e1 : CatalogEntry := .range 101 201 [(1, H.stateId p s1), (2, H.stateId p s2)]
    let cp1 : CatalogCheckpoint := ⟨1, catalogCommit C pin [e1], false⟩
    ValidState p g ∧
    ContiguousFrom H p g [s1, s2] ∧
    SameSegmentation [[s1, s2]] [[s1], [s2]] ∧
    CheckpointSatisfied C pin [e1] false cp1 := by
  intro p g s1 s2 pin e1 cp1
  refine ⟨?_, ?_, ?_, ?_⟩
  · exact ⟨by decide, by decide, ⟨fun _ => ⟨rfl, rfl⟩, fun h => False.elim (h rfl)⟩⟩
  · refine ContiguousFrom.cons ?_ (ContiguousFrom.cons ?_ (ContiguousFrom.nil _))
    · refine ⟨⟨by decide, by simp [allocSum, s1, p], ⟨?_, ?_⟩⟩, ?_, rfl, rfl⟩
      · intro h; simp [s1] at h
      · intro _ h; simp [s1] at h
      · intro h; simp [g] at h
    · refine ⟨⟨by decide, by simp [allocSum, s2, p], ⟨?_, ?_⟩⟩, ?_, rfl, rfl⟩
      · intro h; simp [s2] at h
      · intro _ h; simp [s2] at h
      · intro h; simp [s1] at h
  · intro s
    constructor
    · intro hs
      rcases hs with ⟨b, hb, hsb⟩
      simp at hb
      subst hb
      rcases List.mem_cons.mp hsb with rfl | h2
      · exact ⟨[s1], by simp, by simp⟩
      · rcases List.mem_cons.mp h2 with rfl | h3
        · exact ⟨[s2], by simp, by simp⟩
        · cases h3
    · intro hs
      rcases hs with ⟨b, hb, hsb⟩
      simp at hb
      rcases hb with rfl | rfl
      · simp at hsb; subst hsb; exact ⟨[s1, s2], by simp, by simp⟩
      · simp at hsb; subst hsb; exact ⟨[s1, s2], by simp, by simp⟩
  · exact ⟨Nat.le_refl 1, rfl, fun h => by cases h⟩

/-! ## 7. Successor-outpoint rollover & dual-quorum key rotation -/

structure RolloverStmt where
  oldScope : Scope
  oldFinal : State
  newScope : Scope
  newGenesis : State
  topup : Nat
  exitAmount : Nat
  rolloverFee : Nat
  deriving DecidableEq

/-- A valid successor-outpoint rollover between two scopes on the same network. -/
structure ValidRollover (H : StateHashModel) (r : RolloverStmt) : Prop where
  sameNetwork : r.oldScope.network = r.newScope.network
  oldFinalValid : ValidState r.oldScope r.oldFinal
  oldIsTerminal : r.oldFinal.kind = .final
  newGenesisValid : ValidState r.newScope r.newGenesis
  newIsGenesis : r.newGenesis.seq = 0 ∧ r.newGenesis.kind = .genesis
  distinctOutpoint : r.oldScope.fundingTxid ≠ r.newScope.fundingTxid ∨ r.oldScope.vout ≠ r.newScope.vout
  conservesValue : r.oldScope.total + r.topup = r.newScope.total + r.exitAmount + r.rolloverFee

/-- Dual-quorum authorization of a rollover: both the outgoing and incoming rosters reach threshold. -/
structure DualQuorumRollover
    (H : StateHashModel)
    (nOld kOld nNew kNew : Nat)
    (vOut vIn : Nat → RolloverStmt → Prop)
    (r : RolloverStmt) : Prop where
  valid : ValidRollover H r
  outQuorum : ∃ A, QuorumSet nOld kOld A ∧ ∀ m ∈ A, vOut m r
  inQuorum : ∃ B, QuorumSet nNew kNew B ∧ ∀ m ∈ B, vIn m r

/-- Property 9 (Rollover value conservation): any dual-quorum authenticated rollover preserves total value
    across the outgoing state, top-up, incoming genesis state, exit payout, and rollover fee. -/
theorem rolloverValueConservation
    {H : StateHashModel} {nOld kOld nNew kNew : Nat}
    {vOut vIn : Nat → RolloverStmt → Prop} {r : RolloverStmt}
    (hr : DualQuorumRollover H nOld kOld nNew kNew vOut vIn r) :
    (allocSum r.oldFinal.alloc + r.oldFinal.fee) + r.topup =
    (allocSum r.newGenesis.alloc + r.newGenesis.fee) + r.exitAmount + r.rolloverFee := by
  rw [hr.valid.oldFinalValid.conserves, hr.valid.newGenesisValid.conserves]
  exact hr.valid.conservesValue

/-- Property 10 (Non-terminal cannot roll over): an `amend` or `genesis` state can never authorize a rollover. -/
theorem nonTerminalCannotRollover
    {H : StateHashModel} {r : RolloverStmt}
    (hnotFinal : r.oldFinal.kind ≠ .final) :
    ¬ ValidRollover H r :=
  fun hv => hnotFinal hv.oldIsTerminal

/-- Explicit outgoing-quorum uniqueness assumptions for rollover statements. -/
structure RolloverOutAssumptions (n f : Nat) (F : List Nat)
    (verified signed : Nat → RolloverStmt → Prop) : Prop where
  faultBound : FaultSet n f F
  unforgeableHonest : ∀ m r, m < n → m ∉ F → verified m r → signed m r
  honestSingleRollover : ∀ m r1 r2, m < n → m ∉ F →
    r1.oldScope = r2.oldScope → r1.oldFinal = r2.oldFinal →
    signed m r1 → signed m r2 → r1 = r2

/-- Property 11 (Conditional rollover uniqueness): under `2 * kOld > nOld + fOld`, an honest outgoing
    quorum cannot authorize two distinct successor rollovers from the same terminal state. -/
theorem rolloverUniqueUnderQuorum
    {H : StateHashModel} {nOld kOld fOld nNew1 kNew1 nNew2 kNew2 : Nat}
    {FOld : List Nat} {vOut sOut : Nat → RolloverStmt → Prop}
    {vIn1 vIn2 : Nat → RolloverStmt → Prop} {r1 r2 : RolloverStmt}
    (trust : RolloverOutAssumptions nOld fOld FOld vOut sOut)
    (hbound : nOld + fOld < 2 * kOld)
    (h1 : DualQuorumRollover H nOld kOld nNew1 kNew1 vOut vIn1 r1)
    (h2 : DualQuorumRollover H nOld kOld nNew2 kNew2 vOut vIn2 r2)
    (sameScope : r1.oldScope = r2.oldScope)
    (sameFinal : r1.oldFinal = r2.oldFinal) :
    r1 = r2 := by
  obtain ⟨A, hA, hvA⟩ := h1.outQuorum
  obtain ⟨B, hB, hvB⟩ := h2.outQuorum
  obtain ⟨m, hmA, hmB, hmNotF⟩ := quorumHonestIntersection hA hB trust.faultBound hbound
  have hmLt : m < nOld := hA.bounded m hmA
  have hs1 := trust.unforgeableHonest m r1 hmLt hmNotF (hvA m hmA)
  have hs2 := trust.unforgeableHonest m r2 hmLt hmNotF (hvB m hmB)
  exact trust.honestSingleRollover m r1 r2 hmLt hmNotF sameScope sameFinal hs1 hs2

end ContractLifecycle
