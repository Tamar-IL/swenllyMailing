/** The shape of a mail block. Types only, so the server can share it. */
export type BlockType = 'subject' | 'cover' | 'heading' | 'text' | 'cta' | 'button' | 'picture' | 'rule' | 'gap' | 'footer' | 'field' | 'submit' | 'trigger' | 'send' | 'pause' | 'tag' | 'notify' | 'end' | 'html'
export type Block = {
  type: BlockType; text: string; slot?: number; caption?: string; photo?: boolean; src?: string; rich?: string; plain?: string; url?: string
  fieldType?: string; required?: boolean; placeholder?: string; fromType?: BlockType
  fg?: string; bg?: string; size?: number; bold?: boolean; align?: string; pad?: number; radius?: number; width?: number; height?: number
}
