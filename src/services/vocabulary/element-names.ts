/**
 * @fileoverview The chemical elements up to plutonium, by symbol. The one table behind the variable
 * aliases, the plain meanings of codes, and the unit a mass fraction is reported in.
 * @module services/vocabulary/element-names
 */

/** Element names by symbol, both as the databases' codes and this server's labels write them. */
export const ELEMENT_NAMES: ReadonlyMap<string, string> = new Map(
  'Ac actinium,Ag silver,Al aluminum,Ar argon,As arsenic,At astatine,Au gold,B boron,Ba barium,Be beryllium,Bi bismuth,Br bromine,C carbon,Ca calcium,Cd cadmium,Ce cerium,Cl chlorine,Co cobalt,Cr chromium,Cs cesium,Cu copper,Dy dysprosium,Er erbium,Eu europium,F fluorine,Fe iron,Fr francium,Ga gallium,Gd gadolinium,Ge germanium,H hydrogen,He helium,Hf hafnium,Hg mercury,Ho holmium,I iodine,In indium,Ir iridium,K potassium,Kr krypton,La lanthanum,Li lithium,Lu lutetium,Mg magnesium,Mn manganese,Mo molybdenum,N nitrogen,Na sodium,Nb niobium,Nd neodymium,Ne neon,Ni nickel,Np neptunium,O oxygen,Os osmium,P phosphorus,Pa protactinium,Pb lead,Pd palladium,Pm promethium,Po polonium,Pr praseodymium,Pt platinum,Pu plutonium,Ra radium,Rb rubidium,Re rhenium,Rh rhodium,Rn radon,Ru ruthenium,S sulfur,Sb antimony,Sc scandium,Se selenium,Si silicon,Sm samarium,Sn tin,Sr strontium,Ta tantalum,Tb terbium,Tc technetium,Te tellurium,Th thorium,Ti titanium,Tl thallium,Tm thulium,U uranium,V vanadium,W tungsten,Xe xenon,Y yttrium,Yb ytterbium,Zn zinc,Zr zirconium'
    .split(',')
    .map((entry): [string, string] => {
      const space = entry.indexOf(' ');
      return [entry.slice(0, space), entry.slice(space + 1)];
    }),
);
